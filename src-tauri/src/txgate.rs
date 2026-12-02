//! The transaction gate. Standard library only, so it is unit-tested without Tauri or SQLite.
//!
//! Msingi owns exactly ONE SQLite connection. Every statement, from every screen, runs on it, one at a time. That is what
//! guarantees that a transaction's BEGIN, its statements and its COMMIT all reach the same connection: there is no pool
//! to choose from. The gate adds the rules that a single connection alone does not give:
//!   * while a transaction is open, statements that are not part of it wait (or fail after `wait`) instead of joining it;
//!   * a statement that names a transaction which is not the open one is refused, so nothing runs "after" a rollback;
//!   * a transaction left open by a window that vanished is rolled back once it is older than `stale`;
//!   * whenever the backend says SQLite ended the transaction by itself, the gate forgets it, so later statements cannot run un-protected;
//!   * a failed ROLLBACK discards the connection (SQLite rolls back whatever was open when a connection closes) and a new one is opened on the next call.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard, TryLockError};
use std::time::{Duration, Instant};

/// What the gate needs from the database connection.
pub trait Backend {
    fn begin(&mut self) -> Result<(), String>;
    fn commit(&mut self) -> Result<(), String>;
    fn rollback(&mut self) -> Result<(), String>;
    /// Drops the connection. Anything still open on it is rolled back by SQLite. The next call opens a new one.
    fn discard(&mut self);
    /// Is SQLite really inside a transaction right now?
    fn in_transaction(&mut self) -> bool;
}

#[derive(Clone, Copy, Debug)]
pub struct GateConfig {
    /// How long a statement waits for another transaction to finish before giving up.
    pub wait: Duration,
    /// A transaction open longer than this is treated as abandoned and rolled back when somebody else needs the connection.
    pub stale: Duration,
}

impl Default for GateConfig {
    fn default() -> Self {
        GateConfig { wait: Duration::from_secs(15), stale: Duration::from_secs(45) }
    }
}

pub const BUSY: &str = "database is locked: another save is still in progress. Nothing was saved.";
pub const NOT_ACTIVE: &str = "This save is no longer active (it was rolled back). Nothing was saved.";

struct Open {
    id: u64,
    since: Instant,
}

struct Inner<B> {
    backend: B,
    open: Option<Open>,
    next: u64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GateStatus {
    /// False when the connection was busy running a statement and could not be inspected without waiting.
    pub inspected: bool,
    pub open_tx: Option<u64>,
    pub open_tx_age_ms: Option<u128>,
    pub forced_rollbacks: u64,
    pub rollback_failures: u64,
    pub commit_failures: u64,
}

pub struct Gate<B: Backend> {
    inner: Mutex<Inner<B>>,
    freed: Condvar,
    cfg: GateConfig,
    forced_rollbacks: AtomicU64,
    rollback_failures: AtomicU64,
    commit_failures: AtomicU64,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    // A panic in one statement must not make the database unusable for the rest of the session.
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl<B: Backend> Gate<B> {
    pub fn new(backend: B, cfg: GateConfig) -> Self {
        Gate {
            inner: Mutex::new(Inner { backend, open: None, next: 1 }),
            freed: Condvar::new(),
            cfg,
            forced_rollbacks: AtomicU64::new(0),
            rollback_failures: AtomicU64::new(0),
            commit_failures: AtomicU64::new(0),
        }
    }

    /// Ends the open transaction for certain: ROLLBACK, or, if that fails, discard the connection.
    fn end_open(&self, g: &mut Inner<B>) {
        if g.backend.in_transaction() {
            if g.backend.rollback().is_err() || g.backend.in_transaction() {
                self.rollback_failures.fetch_add(1, Ordering::SeqCst);
                g.backend.discard();
            }
        }
        g.open = None;
        self.freed.notify_all();
    }

    /// Waits until the connection is free for `want` (None = a statement outside any transaction or a new transaction).
    fn acquire(&self, want: Option<u64>) -> Result<MutexGuard<'_, Inner<B>>, String> {
        let deadline = Instant::now() + self.cfg.wait;
        let mut g = lock(&self.inner);
        loop {
            let current = g.open.as_ref().map(|o| (o.id, o.since));
            match (current, want) {
                (None, None) => return Ok(g),
                (None, Some(_)) => return Err(NOT_ACTIVE.into()),
                (Some((a, _)), Some(b)) if a == b => return Ok(g),
                (Some(_), Some(_)) => return Err(NOT_ACTIVE.into()),
                (Some((_, since)), None) => {
                    if since.elapsed() >= self.cfg.stale {
                        self.forced_rollbacks.fetch_add(1, Ordering::SeqCst);
                        self.end_open(&mut g);
                        continue;
                    }
                    let now = Instant::now();
                    if now >= deadline {
                        return Err(BUSY.into());
                    }
                    let nap = (deadline - now).min(Duration::from_millis(200));
                    g = self.freed.wait_timeout(g, nap).unwrap_or_else(|e| e.into_inner()).0;
                }
            }
        }
    }

    /// Starts a write transaction and returns its number.
    pub fn begin(&self) -> Result<u64, String> {
        let mut g = self.acquire(None)?;
        g.backend.begin()?;
        let id = g.next;
        g.next += 1;
        g.open = Some(Open { id, since: Instant::now() });
        Ok(id)
    }

    /// Commits transaction `id`. On any failure the transaction is rolled back for certain before returning.
    pub fn commit(&self, id: u64) -> Result<(), String> {
        let mut g = self.acquire(Some(id))?;
        match g.backend.commit() {
            Ok(()) => {
                g.open = None;
                self.freed.notify_all();
                Ok(())
            }
            Err(e) => {
                self.commit_failures.fetch_add(1, Ordering::SeqCst);
                self.end_open(&mut g);
                Err(format!("{e} Nothing was saved."))
            }
        }
    }

    /// Rolls transaction `id` back. Safe to call for a transaction that has already ended: afterwards it is certain that `id` is not open.
    pub fn rollback(&self, id: u64) {
        let mut g = lock(&self.inner);
        if g.open.as_ref().map(|o| o.id) == Some(id) {
            self.end_open(&mut g);
        }
    }

    /// Runs `f` on the connection: inside transaction `tx` if given, otherwise outside any transaction.
    pub fn with<T>(&self, tx: Option<u64>, f: impl FnOnce(&mut B) -> Result<T, String>) -> Result<T, String> {
        let mut g = self.acquire(tx)?;
        let result = f(&mut g.backend);
        let inside = g.backend.in_transaction();
        match tx {
            Some(_) => {
                if !inside {
                    // SQLite ended it (for example a full disk). Later statements for this number must be refused, not run unprotected.
                    g.open = None;
                    self.freed.notify_all();
                }
            }
            None => {
                if inside {
                    // A statement started a transaction of its own and left it open. Undo it rather than hold the connection.
                    self.end_open(&mut g);
                    return Err("That statement left a transaction open, so it was rolled back. Nothing was saved.".into());
                }
            }
        }
        result
    }

    /// For the health check. Never waits for a running statement.
    pub fn status(&self) -> GateStatus {
        let (inspected, open_tx, age) = match self.inner.try_lock() {
            Ok(g) => (true, g.open.as_ref().map(|o| o.id), g.open.as_ref().map(|o| o.since.elapsed().as_millis())),
            Err(TryLockError::Poisoned(p)) => {
                let g = p.into_inner();
                (true, g.open.as_ref().map(|o| o.id), g.open.as_ref().map(|o| o.since.elapsed().as_millis()))
            }
            Err(TryLockError::WouldBlock) => (false, None, None),
        };
        GateStatus {
            inspected,
            open_tx,
            open_tx_age_ms: age,
            forced_rollbacks: self.forced_rollbacks.load(Ordering::SeqCst),
            rollback_failures: self.rollback_failures.load(Ordering::SeqCst),
            commit_failures: self.commit_failures.load(Ordering::SeqCst),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::thread;

    /// A stand-in connection that records what reached it and can be told to fail.
    #[derive(Default)]
    struct Mock {
        log: Vec<String>,
        in_tx: bool,
        fail_commit: bool,
        fail_rollback: bool,
        fail_begin: bool,
        discarded: u32,
    }
    impl Backend for Mock {
        fn begin(&mut self) -> Result<(), String> {
            if self.fail_begin {
                return Err("database is locked".into());
            }
            self.log.push("BEGIN".into());
            self.in_tx = true;
            Ok(())
        }
        fn commit(&mut self) -> Result<(), String> {
            if self.fail_commit {
                return Err("disk I/O error.".into());
            }
            self.log.push("COMMIT".into());
            self.in_tx = false;
            Ok(())
        }
        fn rollback(&mut self) -> Result<(), String> {
            if self.fail_rollback {
                return Err("disk I/O error".into());
            }
            self.log.push("ROLLBACK".into());
            self.in_tx = false;
            Ok(())
        }
        fn discard(&mut self) {
            self.log.push("DISCARD".into());
            self.discarded += 1;
            self.in_tx = false;
        }
        fn in_transaction(&mut self) -> bool {
            self.in_tx
        }
    }
    fn stmt(b: &mut Mock, s: &str) -> Result<(), String> {
        b.log.push(s.into());
        Ok(())
    }
    fn gate(wait_ms: u64, stale_ms: u64) -> Gate<Mock> {
        Gate::new(Mock::default(), GateConfig { wait: Duration::from_millis(wait_ms), stale: Duration::from_millis(stale_ms) })
    }
    fn log(g: &Gate<Mock>) -> Vec<String> {
        lock(&g.inner).backend.log.clone()
    }

    #[test]
    fn a_transaction_runs_begin_statements_commit_in_order_on_the_one_connection() {
        let g = gate(500, 5000);
        let id = g.begin().unwrap();
        g.with(Some(id), |b| stmt(b, "A")).unwrap();
        g.with(Some(id), |b| stmt(b, "B")).unwrap();
        g.commit(id).unwrap();
        assert_eq!(log(&g), ["BEGIN", "A", "B", "COMMIT"]);
        assert_eq!(g.status().open_tx, None);
    }

    #[test]
    fn a_statement_outside_waits_for_the_open_transaction_and_never_joins_it() {
        let g = Arc::new(gate(3000, 10_000));
        let id = g.begin().unwrap();
        let g2 = g.clone();
        let t = thread::spawn(move || g2.with(None, |b| stmt(b, "OUTSIDE")));
        thread::sleep(Duration::from_millis(150));
        assert_eq!(log(&g), ["BEGIN"], "the outside statement has not run while the transaction is open");
        g.with(Some(id), |b| stmt(b, "INSIDE")).unwrap();
        g.commit(id).unwrap();
        t.join().unwrap().unwrap();
        assert_eq!(log(&g), ["BEGIN", "INSIDE", "COMMIT", "OUTSIDE"]);
    }

    #[test]
    fn two_transactions_never_overlap() {
        let g = Arc::new(gate(5000, 10_000));
        let mut hands = vec![];
        for n in 0..4 {
            let g = g.clone();
            hands.push(thread::spawn(move || {
                let id = g.begin().unwrap();
                g.with(Some(id), |b| stmt(b, &format!("W{n}"))).unwrap();
                thread::sleep(Duration::from_millis(20));
                g.with(Some(id), |b| stmt(b, &format!("W{n}"))).unwrap();
                g.commit(id).unwrap();
            }));
        }
        for h in hands {
            h.join().unwrap();
        }
        let l = log(&g);
        assert_eq!(l.len(), 16);
        for chunk in l.chunks(4) {
            assert_eq!(chunk[0], "BEGIN");
            assert_eq!(chunk[1], chunk[2], "a transaction's statements are not split by another transaction");
            assert_eq!(chunk[3], "COMMIT");
        }
    }

    #[test]
    fn waiting_gives_up_with_a_busy_message_instead_of_hanging() {
        let g = gate(150, 10_000);
        let _id = g.begin().unwrap();
        let e = g.with(None, |b| stmt(b, "X")).unwrap_err();
        assert!(e.contains("database is locked"), "{e}");
        let e = g.begin().unwrap_err();
        assert!(e.contains("database is locked"), "{e}");
    }

    #[test]
    fn statements_for_an_ended_or_unknown_transaction_are_refused() {
        let g = gate(300, 5000);
        let id = g.begin().unwrap();
        g.rollback(id);
        assert_eq!(log(&g), ["BEGIN", "ROLLBACK"]);
        assert!(g.with(Some(id), |b| stmt(b, "LATE")).is_err());
        assert!(g.commit(id).is_err());
        assert!(g.with(Some(999), |b| stmt(b, "NEVER")).is_err());
        g.rollback(id); // harmless a second time
        assert_eq!(log(&g), ["BEGIN", "ROLLBACK"]);
        let id2 = g.begin().unwrap();
        assert!(g.with(Some(id), |b| stmt(b, "OLD")).is_err(), "an old number cannot write into a newer transaction");
        g.commit(id2).unwrap();
    }

    #[test]
    fn an_abandoned_transaction_is_rolled_back_when_someone_else_needs_the_connection() {
        let g = gate(2000, 100);
        let old = g.begin().unwrap();
        g.with(Some(old), |b| stmt(b, "HALF")).unwrap();
        thread::sleep(Duration::from_millis(150));
        let id = g.begin().unwrap(); // would wait for ever without the stale rule
        g.commit(id).unwrap();
        assert_eq!(log(&g), ["BEGIN", "HALF", "ROLLBACK", "BEGIN", "COMMIT"]);
        assert_eq!(g.status().forced_rollbacks, 1);
        assert!(g.commit(old).is_err(), "the abandoned save cannot commit afterwards");
    }

    #[test]
    fn a_failed_commit_is_rolled_back_and_reported() {
        let g = gate(300, 5000);
        let id = g.begin().unwrap();
        lock(&g.inner).backend.fail_commit = true;
        let e = g.commit(id).unwrap_err();
        assert!(e.contains("Nothing was saved"), "{e}");
        assert_eq!(g.status().open_tx, None);
        assert_eq!(g.status().commit_failures, 1);
        assert_eq!(log(&g), ["BEGIN", "ROLLBACK"]);
        lock(&g.inner).backend.fail_commit = false;
        let id2 = g.begin().unwrap();
        g.commit(id2).unwrap();
    }

    #[test]
    fn a_failed_rollback_discards_the_connection_so_nothing_stays_open() {
        let g = gate(300, 5000);
        let id = g.begin().unwrap();
        lock(&g.inner).backend.fail_rollback = true;
        g.rollback(id);
        let st = g.status();
        assert_eq!(st.open_tx, None);
        assert_eq!(st.rollback_failures, 1);
        assert_eq!(lock(&g.inner).backend.discarded, 1);
        lock(&g.inner).backend.fail_rollback = false;
        let id2 = g.begin().unwrap();
        g.commit(id2).unwrap();
    }

    #[test]
    fn if_sqlite_ends_the_transaction_by_itself_later_statements_are_refused() {
        let g = gate(300, 5000);
        let id = g.begin().unwrap();
        let r = g.with(Some(id), |b| {
            b.in_tx = false; // SQLite rolled back on its own (full disk, for example)
            Err::<(), _>("database or disk is full".to_string())
        });
        assert!(r.is_err());
        assert_eq!(g.status().open_tx, None);
        assert!(g.with(Some(id), |b| stmt(b, "WOULD_AUTOCOMMIT")).is_err());
        assert!(!log(&g).contains(&"WOULD_AUTOCOMMIT".to_string()));
        assert!(g.commit(id).is_err());
    }

    #[test]
    fn a_statement_that_leaves_a_transaction_open_is_undone() {
        let g = gate(300, 5000);
        let r = g.with(None, |b| {
            b.in_tx = true; // e.g. a batch that contained its own BEGIN
            Ok(())
        });
        assert!(r.unwrap_err().contains("left a transaction open"));
        assert_eq!(log(&g), ["ROLLBACK"]);
        assert_eq!(g.status().open_tx, None);
    }

    #[test]
    fn a_failed_begin_leaves_nothing_open() {
        let g = gate(300, 5000);
        lock(&g.inner).backend.fail_begin = true;
        assert!(g.begin().is_err());
        assert_eq!(g.status().open_tx, None);
        lock(&g.inner).backend.fail_begin = false;
        let id = g.begin().unwrap();
        g.commit(id).unwrap();
    }

    #[test]
    fn status_never_waits_for_a_running_statement() {
        let g = Arc::new(gate(300, 5000));
        let g2 = g.clone();
        let t = thread::spawn(move || {
            g2.with(None, |_b| {
                thread::sleep(Duration::from_millis(400));
                Ok(())
            })
        });
        thread::sleep(Duration::from_millis(100));
        let started = Instant::now();
        let st = g.status();
        assert!(started.elapsed() < Duration::from_millis(100));
        assert!(!st.inspected);
        t.join().unwrap().unwrap();
        assert!(g.status().inspected);
    }

    #[test]
    fn a_panic_inside_a_statement_does_not_brick_the_database() {
        let g = Arc::new(gate(300, 5000));
        let g2 = g.clone();
        let _ = thread::spawn(move || {
            let _ = g2.with(None, |_b| -> Result<(), String> { panic!("boom") });
        })
        .join();
        g.with(None, |b| stmt(b, "STILL WORKS")).unwrap();
    }
}
