# Don Powers OS
Private business command centre. `web/` is the whole app (no build step). GitHub Pages serves it; the Android APK is a thin shell that loads it, so updating the app = upload files to GitHub. Rebuild the APK only if the native shell changes.
See SETUP.md for the phone-only steps and docs/ for architecture.
