#!/usr/bin/env bash
# Off-device unit test for the pure job core (ToolCatalog/Preflight/JobStore).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
JAVAC="C:/Program Files/Microsoft/jdk-17.0.21.21-hotspot/bin/javac.exe"
JAVA="C:/Program Files/Microsoft/jdk-17.0.21.21-hotspot/bin/java.exe"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
"$JAVAC" -encoding UTF-8 -d "$OUT" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/ToolCatalog.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/Preflight.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/JobStore.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/ActionAckPolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/PosturePolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/EchoGuard.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/WakeGuard.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/VisionParams.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/AudioEvidence.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/CommandGate.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/LocalVisionPolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/ReplyGesturePolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/ChatResiliencePolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/MotionPolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/BatteryPolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/WakeEchoPolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/SdkGesturePolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/SpeakingAnimPolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/TelephonyPolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/CallPolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/EmergencyPolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/EmergencyStateMachine.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/CallRoutePolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/AudioFrameCodec.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/PcmResampler.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/VisionChatPolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/ChannelWaitPolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/WifiPolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/WifiQrPolicy.java" \
  "$ROOT/app/src/main/java/com/ubt/companion/job/WifiQrSessionPolicy.java" \
  "$ROOT/tools/job-core-test/JobCoreTest.java"
"$JAVA" -cp "$OUT" com.ubt.companion.job.JobCoreTest
