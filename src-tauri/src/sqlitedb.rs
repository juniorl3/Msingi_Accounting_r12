//! The one SQLite connection Msingi uses, owned by Rust. Statements arrive from the screens as Tauri commands and
//! are run through `txgate::Gate`, which keeps a transaction's BEGIN, statements and COMMIT on this single connection.
//!
//! NOTE: this file needs the `rusqlite` and `serde_json` crates and has only been type-checked against stand-ins,
//! never compiled with the real crates or run. See MILESTONE_V0.14.6 for the checks still to do on a real build.

use crate::txgate::{Backend, Gate, GateConfig};
use rusqlite::types::{Value as Sql, ValueRef};
use rusqlite::Connection;
use serde_json::{Map, Number, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

/// How long SQLite itself waits when ANOTHER program (antivirus, a backup tool, a second copy of Msingi) holds the file lock.
const OUTSIDE_LOCK_WAIT: Duration = Duration::from_millis(8000);

pub struct SqliteBackend {
    path: PathBuf,
    conn: Option<Connection>,
    /// How many times a connection has been opened since Msingi started (1 is normal; more means it was discarded after a failure).
    pub opened: u64,
}

impl SqliteBackend {
    pub fn new(path: PathBuf) -> Self {
        SqliteBackend { path, conn: None, opened: 0 }
    }

    /// The connection, opened on first use. A failed open is not remembered: the next call tries again.
    pub fn conn(&mut self) -> Result<&mut Connection, String> {
        if self.conn.is_none() {
            if let Some(dir) = self.path.parent() {
                std::fs::create_dir_all(dir).map_err(|e| format!("Could not create the data folder: {e}"))?;
            }
            let c = Connection::open(&self.path).map_err(|e| format!("Could not open the database: {e}"))?;
            c.busy_timeout(OUTSIDE_LOCK_WAIT).map_err(|e| e.to_string())?;
            c.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;")
                .map_err(|e| format!("Could not set up the database: {e}"))?;
            self.opened += 1;
            self.conn = Some(c);
        }
        match self.conn.as_mut() {
            Some(c) => Ok(c),
            None => Err("The database is not open.".into()),
        }
    }
}

impl Backend for SqliteBackend {
    fn begin(&mut self) -> Result<(), String> {
        self.conn()?.execute_batch("BEGIN IMMEDIATE").map_err(|e| e.to_string())
    }
    fn commit(&mut self) -> Result<(), String> {
        self.conn()?.execute_batch("COMMIT").map_err(|e| e.to_string())
    }
    fn rollback(&mut self) -> Result<(), String> {
        match self.conn.as_mut() {
            Some(c) => c.execute_batch("ROLLBACK").map_err(|e| e.to_string()),
            None => Ok(()),
        }
    }
    fn discard(&mut self) {
        self.conn = None; // dropping the connection closes it; SQLite rolls back anything still open
    }
    fn in_transaction(&mut self) -> bool {
        match self.conn.as_ref() {
            Some(c) => !c.is_autocommit(),
            None => false,
        }
    }
}

pub type Db = Arc<Gate<SqliteBackend>>;

pub fn new_db(path: PathBuf) -> Db {
    Arc::new(Gate::new(SqliteBackend::new(path), GateConfig::default()))
}

/// Transaction control must go through db_begin / db_commit / db_rollback, or the gate could not keep the connection safe.
pub fn check_sql(sql: &str) -> Result<(), String> {
    let first = sql.trim_start().split(|c: char| !c.is_ascii_alphabetic()).next().unwrap_or("").to_ascii_lowercase();
    if matches!(first.as_str(), "begin" | "commit" | "end" | "rollback" | "savepoint" | "release") {
        return Err("Transactions are controlled by Msingi itself; a statement may not begin, commit or roll back one.".into());
    }
    if first.is_empty() {
        return Err("Empty SQL statement.".into());
    }
    Ok(())
}

fn to_sql(v: &Value) -> Result<Sql, String> {
    Ok(match v {
        Value::Null => Sql::Null,
        Value::Bool(b) => Sql::Integer(if *b { 1 } else { 0 }),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Sql::Integer(i)
            } else if let Some(u) = n.as_u64() {
                match i64::try_from(u) {
                    Ok(i) => Sql::Integer(i),
                    Err(_) => Sql::Real(u as f64),
                }
            } else {
                match n.as_f64() {
                    Some(f) => Sql::Real(f),
                    None => return Err("A number could not be passed to the database.".into()),
                }
            }
        }
        Value::String(s) => Sql::Text(s.clone()),
        Value::Array(_) | Value::Object(_) => return Err("Lists and objects cannot be passed to the database as values.".into()),
    })
}

fn bind(params: &[Value]) -> Result<Vec<Sql>, String> {
    params.iter().map(to_sql).collect()
}

fn from_ref(r: ValueRef<'_>) -> Value {
    match r {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => Value::Number(Number::from(i)),
        ValueRef::Real(f) => match Number::from_f64(f) {
            Some(n) => Value::Number(n),
            None => Value::Null,
        },
        ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(b) => Value::Array(b.iter().map(|x| Value::Number(Number::from(*x as i64))).collect()),
    }
}

/// Runs one statement (or, with no parameters, several). Returns (rows changed, id of the last row inserted).
pub fn execute(b: &mut SqliteBackend, sql: &str, params: &[Value]) -> Result<(u64, i64), String> {
    check_sql(sql)?;
    let values = bind(params)?;
    let c = b.conn()?;
    if values.is_empty() {
        c.execute_batch(sql).map_err(|e| e.to_string())?;
    } else {
        let mut stmt = c.prepare(sql).map_err(|e| e.to_string())?;
        let mut rows = stmt.query(rusqlite::params_from_iter(values)).map_err(|e| e.to_string())?;
        while rows.next().map_err(|e| e.to_string())?.is_some() {} // a statement such as PRAGMA may return rows; they are not wanted here
    }
    c.query_row("SELECT changes(), last_insert_rowid()", rusqlite::params![], |r| {
        let changes: i64 = r.get(0)?;
        let id: i64 = r.get(1)?;
        Ok((changes.max(0) as u64, id))
    })
    .map_err(|e| e.to_string())
}

/// Runs one query and returns its rows as a JSON array of objects keyed by column name.
pub fn select(b: &mut SqliteBackend, sql: &str, params: &[Value]) -> Result<Value, String> {
    check_sql(sql)?;
    let values = bind(params)?;
    let c = b.conn()?;
    let mut stmt = c.prepare(sql).map_err(|e| e.to_string())?;
    let names: Vec<String> = stmt.column_names().iter().map(|s| s.to_string()).collect();
    let mut rows = stmt.query(rusqlite::params_from_iter(values)).map_err(|e| e.to_string())?;
    let mut out: Vec<Value> = Vec::new();
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let mut m = Map::new();
        for (i, name) in names.iter().enumerate() {
            let cell = row.get_ref(i).map_err(|e| e.to_string())?;
            m.insert(name.clone(), from_ref(cell));
        }
        out.push(Value::Object(m));
    }
    Ok(Value::Array(out))
}

/// Journal mode and SQLite's own quick check, for the health page.
pub fn deep_status(b: &mut SqliteBackend) -> Result<(String, Vec<String>, u64), String> {
    let opened = b.opened;
    let c = b.conn()?;
    let mode: String = c.query_row("PRAGMA journal_mode", rusqlite::params![], |r| r.get(0)).map_err(|e| e.to_string())?;
    let mut stmt = c.prepare("PRAGMA quick_check").map_err(|e| e.to_string())?;
    let mut rows = stmt.query(rusqlite::params![]).map_err(|e| e.to_string())?;
    let mut checks = Vec::new();
    while let Some(r) = rows.next().map_err(|e| e.to_string())? {
        let line: String = r.get(0).map_err(|e| e.to_string())?;
        checks.push(line);
    }
    Ok((mode, checks, opened))
}

pub fn exec_json(changed: u64, id: i64) -> Value {
    let mut m = Map::new();
    m.insert("rowsAffected".into(), Value::Number(Number::from(changed)));
    m.insert("lastInsertId".into(), Value::Number(Number::from(id)));
    Value::Object(m)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transaction_statements_are_refused() {
        for s in ["BEGIN", " begin immediate", "COMMIT;", "end transaction", "ROLLBACK", "savepoint a", "RELEASE a", "  "] {
            assert!(check_sql(s).is_err(), "{s}");
        }
        for s in ["SELECT 1", "insert into t values (1)", "PRAGMA table_info(t)", "VACUUM INTO 'x'", "WITH a AS (SELECT 1) SELECT * FROM a", "CREATE TABLE beginnings (a)"] {
            assert!(check_sql(s).is_ok(), "{s}");
        }
    }
}
