# DeepSeek Kit for Android

A WebView app that opens chat.deepseek.com and runs the extension's content scripts, unchanged.
It needs Android 8 or newer. Sign in with email or phone: Google sign-in does not work inside a WebView.

## Releasing

Push a `v*` tag as usual. The release workflow attaches `DeepSeek-Kit-<version>.apk` next to the extension ZIP.
Install it over the old app; your data stays. Android needs the version in `manifest.json` to not go down.

### One-time setup

Under **Settings → Secrets and variables → Actions**, add:

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | the signing keystore, base64-encoded (`base64 -w0 release.keystore`) |
| `ANDROID_KEYSTORE_PASSWORD` | its password |

Never commit the keystore, and keep your own copy. An APK signed with a different key cannot update
the installed app, and uninstalling deletes the Kit data (export a backup first).

## Building locally (Ubuntu)

```sh
sudo apt-get install default-jdk-headless aapt apksigner zipalign dalvik-exchange android-sdk-platform-23
KEYSTORE=/path/to/release.keystore KEYSTORE_PASSWORD=... android/build.sh
node android/test/phone.js   # after `npm ci` and `npx playwright install chromium`
```

## Limits

The wrapper only provides `chrome.storage.local`, the manifest version and file saving. If the extension
starts using another extension API or permission, `web/shim.js` needs to provide it.
