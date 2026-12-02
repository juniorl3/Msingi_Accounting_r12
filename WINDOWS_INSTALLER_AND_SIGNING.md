# Windows installer and code signing — Msingi Accounting v0.14.6

**Status: prepared, not proven.** The installer settings, the signing switch, the signature check and the install test are written, but nothing here could be run on Windows. No installer has been built or signed by me, and I cannot sign for you: signing needs a certificate issued to GTN Global Network, which only you can buy and hold.

## What is set up
| Item | State |
|---|---|
| NSIS `.exe` and `.msi` installers via `BUILD_WINDOWS.bat` | Existing; builds on your Windows PC (needs Node 20+, Rust, Visual Studio C++ Build Tools, internet). |
| WebView2 | The installer carries the offline WebView2 runtime, so it also installs on a PC with no internet. This makes the installer large (about 150 MB more). |
| Signing switch | **New.** Set one of the variables below before running `BUILD_WINDOWS.bat`; with none set the build stays unsigned, as before. |
| Signature and checksum report | **New.** After every build, `build-logs\installer-report.txt` lists each installer's SHA-256 and signature status. If signing was on and any installer is not validly signed, the build ends with an error. |
| Install test | **New, never run.** `scripts\installer-smoke-test.ps1` does a silent clean install, first start, reinstall over the top, and uninstall, and checks the database survives each step. It is also in the GitHub Windows workflow (marked as allowed to fail until it has been seen to work). **Run it only on a disposable test PC**: it refuses if Msingi or a Msingi database already exists. |

## Getting a certificate (your decision)
Windows only trusts an installer signed with a code-signing certificate from a certificate authority. Since mid-2023 the private key for these certificates must be kept on a hardware token or in a cloud signing service, so the key cannot simply be a `.pfx` file on disk. Ask the certificate authority which options they offer to a business in Tanzania, and the price, before buying; I have not checked this. Two ways the builder can use one:
1. **Certificate in the Windows certificate store (including a hardware token plugged into the build PC).**
   `set MSINGI_SIGN_THUMBPRINT=<the 40-character thumbprint>` then run `BUILD_WINDOWS.bat`. Optionally `set MSINGI_TIMESTAMP_URL=<the CA's timestamp address>`; the default is DigiCert's. The timestamp lets the signature stay valid after the certificate expires.
2. **A cloud signing service or your own command.**
   `set MSINGI_SIGN_COMMAND=<command with %1 where the file goes>`. The command is run for every file that needs signing, so it must work non-interactively.
   Use the same Command Prompt window for `set` and the build, or set them as user environment variables.

## What signing will and will not do
- It shows "GTN Global Network" as the publisher and lets people detect tampering.
- It does **not** guarantee that SmartScreen stays quiet: Microsoft also weighs how many people have downloaded and run a file, so a new signed installer may still warn at first. Do not promise customers it will not.
- Antivirus programs sometimes flag new, unfamiliar installers whether or not they are signed. Test on a PC with Windows Defender, and give customers the SHA-256 from the report so they can check their copy.

## Upgrade and data safety (from the source; verify with the tests below)
- The app identifier `com.msingi.accounting` is unchanged, so a new installer upgrades the old one instead of installing beside it.
- The database lives in the user's app-data folder (`%APPDATA%\com.msingi.accounting` and/or `%LOCALAPPDATA%\com.msingi.accounting`), not in the program folder, so reinstalling should not touch it. The install test checks exactly this.
- The installer is set to let the person choose "for me only" or "for all users". A PC that has Msingi installed one way and then the other could end up with two copies. Keep to one choice on each PC (for a single shop PC, "for me only" is the simpler one).
- Always back up first (Settings > Backup), and install on a copy of the data before a production PC.

## How to run each check
1. **Build:** `BUILD_WINDOWS.bat`, type BUILD. Read `build-logs\installer-report.txt`.
2. **Signature by hand:** right-click the installer > Properties > Digital Signatures, or in PowerShell `Get-AuthenticodeSignature .\Msingi*-setup.exe`. Status should be `Valid` and the signer GTN Global Network.
3. **Install test (disposable PC only):** in PowerShell, `./scripts/installer-smoke-test.ps1 -Installer "C:\path\Msingi Accounting_0.14.6_x64-setup.exe"`. It prints `SMOKE TEST PASSED` or says which step failed.
4. **By hand:** sections A and B of `WINDOWS_ACCEPTANCE_TEST.md` (clean install; upgrade keeps data), plus the signed/unsigned check above.

## Still not done
- No certificate, so no signed installer exists.
- The installer has never been built or tested by me; the install test has never run.
- Windows 10 and Windows 11 behaviour, Defender/SmartScreen reaction and the "two copies" case are all untested.
