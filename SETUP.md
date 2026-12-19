# Setup (phone only)
1. Create a PRIVATE GitHub repo (e.g. `don-powers-os`). Upload everything from this zip, keeping folders (`.github`, `web`, ...).
2. Settings > Pages > Source: **GitHub Actions**. Actions tab > "Deploy app (web)" > Run workflow. Wait for green.
3. One-time signing key: Settings > Secrets and variables > Actions > New secret. Name `ANDROID_KEYSTORE_BASE64`, value = the text in `SIGNING_KEY_PRIVATE.txt` (kept OUTSIDE the repo). Without it, each new APK cannot be installed over the old one.
4. Actions > "Build Android APK" > Run workflow. When green, open the run, download artifact **DonPowersOS-apk**, unzip, install the APK.
5. From then on: change files in `web/`, commit, and the app updates itself (an "Update ready" banner appears). Bump `web/version.json` and `VERSION` in `web/js/core.js` together to trigger the banner.
Keep the repo private. Never commit passwords, API keys or tokens.
