#!/usr/bin/env bash
# Offline APK build: aapt2 -> javac -> d8 -> zipalign -> apksigner.
set -e
cd "$(dirname "$0")"

BT="/d/AndroidSdk/build-tools/35.0.0"
PLAT="/d/AndroidSdk/platforms/android-35/android.jar"
BUILD="/c/temp/ubtapp-build"
PASS="ubt-shell-2026"
VERSION="$(cat ../VERSION)"

echo "[1/8] compile mini-program"
node ../compiler/build.mjs

echo "[2/8] stage assets"
rm -rf app/src/main/assets/www
mkdir -p app/src/main/assets
cp -r ../www app/src/main/assets/www

echo "[3/8] aapt2 compile"
rm -rf "$BUILD"
mkdir -p "$BUILD/gen" "$BUILD/classes" "$BUILD/dex" "$BUILD/res" dist
"$BT/aapt2.exe" compile --dir app/src/main/res -o "$BUILD/res.zip"

echo "[4/8] aapt2 link"
"$BT/aapt2.exe" link -o "$BUILD/unsigned.apk" -I "$PLAT" \
  --manifest app/src/main/AndroidManifest.xml \
  -A app/src/main/assets \
  --java "$BUILD/gen" \
  "$BUILD/res.zip"

echo "[5/8] javac"
find app/src/main/java "$BUILD/gen" -name '*.java' | sed 's|^/c/|C:/|' > "$BUILD/sources.txt"
javac -encoding UTF-8 -source 8 -target 8 -Xlint:-options \
  -bootclasspath "$PLAT" -d "$BUILD/classes" @"$BUILD/sources.txt"

echo "[6/8] d8"
CLS=$(find "$BUILD/classes" -name '*.class' | sed 's|^/c/|C:/|' | tr '\n' ' ')
cmd //c "D:\\AndroidSdk\\build-tools\\35.0.0\\d8.bat --release --min-api 29 --lib D:\\AndroidSdk\\platforms\\android-35\\android.jar --output C:\\temp\\ubtapp-build\\dex $CLS"

python - "$BUILD/unsigned.apk" "$BUILD/dex/classes.dex" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'a', zipfile.ZIP_DEFLATED) as z:
    z.write(sys.argv[2], 'classes.dex')
print('dex injected')
PY

echo "[7/8] align"
"$BT/zipalign.exe" -f 4 "$BUILD/unsigned.apk" "$BUILD/aligned.apk"

echo "[8/8] sign"
if [ ! -f keystore/ubt-app.jks ]; then
  mkdir -p keystore
  keytool -genkeypair -keystore keystore/ubt-app.jks -alias ubtapp \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$PASS" -keypass "$PASS" \
    -dname "CN=YunBanZhang, OU=Companion, O=Tingxin, L=Xinyang, ST=Henan, C=CN" >/dev/null 2>&1
fi
java -jar "$BT/lib/apksigner.jar" sign \
  --ks keystore/ubt-app.jks --ks-key-alias ubtapp \
  --ks-pass "pass:$PASS" --key-pass "pass:$PASS" \
  --out "dist/yunbanzhang-$VERSION.apk" "$BUILD/aligned.apk"

java -jar "$BT/lib/apksigner.jar" verify --print-certs "dist/yunbanzhang-$VERSION.apk" | head -4
ls -lh "dist/yunbanzhang-$VERSION.apk"
