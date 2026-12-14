#!/bin/sh
# Usage: KEYSTORE=/path/to/release.keystore KEYSTORE_PASSWORD=... android/build.sh
# Without a key it stops. ALLOW_NEW_KEY=1 makes a throwaway one, for checking the build only.
# Ubuntu packages: default-jdk-headless aapt apksigner zipalign dalvik-exchange android-sdk-platform-23
set -e
[ -z "$KEYSTORE" ] || KEYSTORE=$(realpath "$KEYSTORE")
cd "$(dirname "$0")"; EXT=$(cd .. && pwd)
JAR=/usr/lib/android-sdk/platforms/android-23/android.jar
rm -rf build dist; mkdir -p build/classes build/assets dist
if [ -z "$KEYSTORE" ]; then
  [ "$ALLOW_NEW_KEY" = 1 ] || { echo "No KEYSTORE given: an APK signed with a new key cannot update the installed app." >&2; exit 1; }
  KEYSTORE=build/throwaway.keystore; KEYSTORE_PASSWORD=throwaway
  keytool -genkeypair -keystore $KEYSTORE -storepass $KEYSTORE_PASSWORD -keypass $KEYSTORE_PASSWORD -alias dck -keyalg RSA -keysize 2048 -validity 1 -dname CN=Throwaway
fi
[ -f "$KEYSTORE" ] && [ -n "$KEYSTORE_PASSWORD" ] || { echo "KEYSTORE file or KEYSTORE_PASSWORD is missing." >&2; exit 1; }
export KEYSTORE_PASSWORD
VERSION=$(python3 assemble.py "$EXT" build/assets/kit.js)
CODE=$(echo "$VERSION" | awk -F. '{print $1*10000+$2*100+$3}')
javac -nowarn --release 8 -cp $JAR -d build/classes $(find java -name '*.java')
dalvik-exchange --dex --min-sdk-version=26 --output=build/classes.dex build/classes
aapt package -f -M AndroidManifest.xml -S res -A build/assets -I $JAR --min-sdk-version 26 --target-sdk-version 34 \
  --version-code $CODE --version-name "$VERSION" -F build/unsigned.apk
(cd build && aapt add unsigned.apk classes.dex >/dev/null)
zipalign -f 4 build/unsigned.apk build/aligned.apk
apksigner sign --ks "$KEYSTORE" --ks-pass env:KEYSTORE_PASSWORD --min-sdk-version 26 --out dist/DeepSeek-Kit-$VERSION.apk build/aligned.apk
apksigner verify dist/DeepSeek-Kit-$VERSION.apk
ls -l dist/DeepSeek-Kit-$VERSION.apk
