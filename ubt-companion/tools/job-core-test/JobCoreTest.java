package com.ubt.companion.job;

import java.util.List;
import java.util.Map;

/** Off-device unit test for the pure job core. Run via tools/job-core-test/run.sh. */
public final class JobCoreTest {

    private static int passed = 0;
    private static int failed = 0;

    public static void main(String[] args) {
        catalog();
        preflight();
        idempotency();
        sessions();
        actionAck();
        posture();
        echoGuard();
        wakeGuard();
        vision();
        localVision();
        replyGesture();
        chatResilience();
        motionPolicy();
        batteryPolicy();
        wakeEchoPolicy();
        sdkGesturePolicy();
        speakingAnimPolicy();
        telephonyPolicy();
        callPolicy();
        emergencyAiCall();
        visionChatPolicy();
        channelWaitPolicy();
        wifiPolicy();
        wifiQrPolicy();
        audioEvidence();
        commandGate();
        logRing();
        System.out.println("RESULT passed=" + passed + " failed=" + failed);
        if (failed > 0) {
            System.exit(1);
        }
    }

    private static void check(String name, boolean cond) {
        if (cond) {
            passed++;
            System.out.println("PASS " + name);
        } else {
            failed++;
            System.out.println("FAIL " + name);
        }
    }

    private static void catalog() {
        check("catalog has 15 tools", ToolCatalog.size() == 15);
        check("unknown tool is null", ToolCatalog.spec("nope") == null);
        check("notify is high+approval",
                "high".equals(ToolCatalog.spec("notify").risk)
                        && ToolCatalog.spec("notify").requiresApproval);
        check("move needs preflight", ToolCatalog.spec("move").motionPreflight);
        check("move is mutating", ToolCatalog.spec("move").mutating);
        check("get_state is read-only", !ToolCatalog.spec("get_state").mutating);
    }

    private static Preflight.State state() {
        Preflight.State s = new Preflight.State();
        s.battery = 80;
        s.posture = 1;
        s.irMm = 1200;
        return s;
    }

    private static void preflight() {
        check("motion allowed", Preflight.checkMotion(state(), true).ok);
        Preflight.State charging = state();
        charging.charging = true;
        Preflight.Decision d = Preflight.checkMotion(charging, true);
        check("charging denied", !d.ok && "charging".equals(d.code));
        check("charging message is chinese", d.message.contains("充电"));
        Preflight.State low = state();
        low.battery = 19;
        check("low battery denied", "low_battery".equals(Preflight.checkMotion(low, false).code));
        Preflight.State unknownBattery = state();
        unknownBattery.battery = -1;
        check("unknown battery allowed", Preflight.checkMotion(unknownBattery, false).ok);
        Preflight.State privacy = state();
        privacy.privacy = true;
        check("privacy denied", "privacy_on".equals(Preflight.checkMotion(privacy, false).code));
        Preflight.State fallen = state();
        fallen.posture = 8;
        Preflight.Decision f = Preflight.checkMotion(fallen, false);
        check("fallen denied", !f.ok && "fallen".equals(f.code));
        check("fallen message names posture", f.message.contains("平躺"));
        Preflight.State staleFallen = state();
        staleFallen.posture = 8;
        staleFallen.postureStale = true;
        Preflight.Decision sf = Preflight.checkMotion(staleFallen, true);
        check("stale fallen denied with reset hint", !sf.ok && "posture_stale".equals(sf.code)
                && sf.message.contains("姿态传感器可能没更新")
                && sf.message.contains("我已经站好了"));
        Preflight.State resetStanding = state();
        resetStanding.posture = 1;
        resetStanding.postureStale = false;
        check("posture reset allows motion preflight", Preflight.checkMotion(resetStanding, true).ok);
        Preflight.State sitting = state();
        sitting.posture = 4;
        check("sitting denied", "posture_unstable".equals(Preflight.checkMotion(sitting, false).code));
        Preflight.State blocking = state();
        blocking.irMm = 399;
        check("forward obstacle denied", "obstacle".equals(Preflight.checkMotion(blocking, true).code));
        check("blocked distance still allows backward", Preflight.checkMotion(blocking, false).ok);
        Preflight.State clear = state();
        clear.irMm = 400;
        check("400mm is not blocking", Preflight.checkMotion(clear, true).ok);
    }

    private static void idempotency() {
        long t = 1000000L;
        JobStore.putIdem("k1", "{\"ok\":true}", t);
        check("idem hit", "{\"ok\":true}".equals(JobStore.getIdem("k1", t + 1000)));
        check("idem miss unknown", JobStore.getIdem("k2", t) == null);
        check("scoped key differs per session",
                !JobStore.scopedKey("sA", "k").equals(JobStore.scopedKey("sB", "k")));
        check("scoped key empty sid falls back",
                "k".equals(JobStore.scopedKey("", "k")) && "k".equals(JobStore.scopedKey(null, "k")));
        check("idem expires after 10min",
                JobStore.getIdem("k1", t + JobStore.IDEM_TTL_MS + 1) == null);
        long t2 = t + 2000000L;
        JobStore.putIdem("k3", "x", t2);
        check("idem ttl boundary keeps", "x".equals(JobStore.getIdem("k3", t2 + JobStore.IDEM_TTL_MS)));
        for (int i = 0; i < JobStore.IDEM_MAX + 20; i++) {
            JobStore.putIdem("bulk" + i, "y", t2);
        }
        check("idem capped", JobStore.idemSize() <= JobStore.IDEM_MAX);
    }

    private static void sessions() {
        long t = 5000L;
        check("running gate passes", JobStore.gate("s1", "say", t) == null);
        Map<String, Object> paused = JobStore.setStatus("s1", JobStore.PAUSED, t);
        check("pause snapshot", paused != null && "paused".equals(paused.get("status")));
        check("paused blocks say", "session_paused".equals(JobStore.gate("s1", "say", t)));
        check("paused allows stop", JobStore.gate("s1", "stop", t) == null);
        check("paused allows get_state", JobStore.gate("s1", "get_state", t) == null);
        JobStore.setStatus("s1", JobStore.RUNNING, t);
        check("resume unblocks", JobStore.gate("s1", "say", t) == null);
        JobStore.setStatus("s1", JobStore.CANCELLED, t);
        check("cancelled blocks move", "session_cancelled".equals(JobStore.gate("s1", "move", t)));
        Map<String, Object> revive = JobStore.setStatus("s1", JobStore.RUNNING, t);
        check("cancelled cannot revive", "cancelled".equals(revive.get("status")));
        check("unknown session gate passes", JobStore.gate("nope-session", "say", t) == null);
        JobStore.touch("s2", "step-9", "move", false, "充电中", t);
        Map<String, Object> snap = JobStore.state("s2", t);
        check("touch records error", snap != null && "充电中".equals(snap.get("lastError")));
        check("state latest fallback", JobStore.state(null, t) != null);
    }

    private static void actionAck() {
        check("action timeout covers 3500ms action_time",
                ActionAckPolicy.ACTION_TIMEOUT_MS >= 3500);
        check("action timeout is 15000ms", ActionAckPolicy.ACTION_TIMEOUT_MS == 15000L);
        check("timeout code is not -1/0",
                ActionAckPolicy.TIMEOUT_CODE != -1L && ActionAckPolicy.TIMEOUT_CODE != 0L);
        check("timeout maps to action_timeout",
                "action_timeout".equals(ActionAckPolicy.failureCode(true, -1)));
        check("real SDK -1 preserved",
                "-1".equals(ActionAckPolicy.failureCode(false, -1)));
        check("real SDK 403 preserved",
                "403".equals(ActionAckPolicy.failureCode(false, 403)));
        check("timeout detected only by timeout code",
                ActionAckPolicy.isTimeout(ActionAckPolicy.TIMEOUT_CODE)
                        && !ActionAckPolicy.isTimeout(-1));
    }

    private static void posture() {
        check("posture refresh waits 3000ms", PosturePolicy.REFRESH_WAIT_MS == 3000L);
        check("subscribe timeout bounded <=1500ms",
                PosturePolicy.SUBSCRIBE_TIMEOUT_MS <= 1500L
                        && PosturePolicy.SUBSCRIBE_TIMEOUT_MS >= 200L);
        check("refresh cooldown is 30s", PosturePolicy.REFRESH_COOLDOWN_MS == 30000L);
        check("cooldown active within 30s", PosturePolicy.inCooldown(1000L, 30999L));
        check("cooldown expires at 30s", !PosturePolicy.inCooldown(1000L, 31000L));
        check("no cooldown before first refresh", !PosturePolicy.inCooldown(0L, 5000L));
        check("cooldown remaining computed", PosturePolicy.cooldownRemaining(1000L, 21000L) == 10000L);
        check("cooldown remaining zero when expired",
                PosturePolicy.cooldownRemaining(1000L, 60000L) == 0L);
        check("fresh event after refresh start counts",
                PosturePolicy.refreshed(2000L, 1000L));
        check("old event is stale", !PosturePolicy.refreshed(900L, 1000L));
        check("no event is stale", !PosturePolicy.refreshed(0L, 1000L));
        check("age unknown is -1", PosturePolicy.ageMs(0L, 5000L) == -1L);
        check("age computed", PosturePolicy.ageMs(1000L, 4500L) == 3500L);
        check("age never negative", PosturePolicy.ageMs(5000L, 1000L) == 0L);
        check("posture manual reset only fall postures",
                PosturePolicy.canManualReset(7) && PosturePolicy.canManualReset(8)
                        && !PosturePolicy.canManualReset(1) && !PosturePolicy.canManualReset(4)
                        && !PosturePolicy.canManualReset(-1));
        check("posture reset explicit confirmations",
                "我已经站好了".equals(PosturePolicy.resetReason("我已经站好了"))
                        && "我站好了".equals(PosturePolicy.resetReason("我站好了。"))
                        && "站直了".equals(PosturePolicy.resetReason("站直了！"))
                        && "复位姿态".equals(PosturePolicy.resetReason("请帮我复位姿态吧"))
                        && "复位姿态".equals(PosturePolicy.resetReason("复位姿态")));
        check("posture reset questions/rejections do nothing",
                PosturePolicy.resetReason("我站好了吗") == null
                        && PosturePolicy.resetReason("我站好了？") == null
                        && PosturePolicy.resetReason("怎么复位姿态") == null
                        && PosturePolicy.resetReason("复位姿态是什么意思") == null
                        && PosturePolicy.resetReason("我摔倒了") == null
                        && PosturePolicy.resetReason("给妈妈打电话") == null
                        && PosturePolicy.resetReason("") == null
                        && PosturePolicy.resetReason(null) == null);
        check("posture stale rules",
                PosturePolicy.isStale(8, 1000L, 0L, 200000L)
                        && PosturePolicy.isStale(7, 1000L, 2000L, 2500L)
                        && !PosturePolicy.isStale(8, 1000L, 0L, 31000L)
                        && !PosturePolicy.isStale(1, 1000L, 5000L, 999999L)
                        && !PosturePolicy.isStale(8, 0L, 0L, 999999L));
        check("motion stale fallen hint text",
                com.ubt.companion.job.MotionPolicy.moveBlockReason(false, 90, 1200, 8, 25, 500, false, true)
                        .contains("我已经站好了")
                        && com.ubt.companion.job.MotionPolicy.moveBlockReason(false, 90, 1200, 8, 25, 500, false, false)
                        .contains("扶正站稳")
                        && com.ubt.companion.job.MotionPolicy.moveBlockReason(false, 90, 1200, 1, 25, 500, false, false) == null);
    }

    private static void echoGuard() {
        EchoGuard g = new EchoGuard();
        long t = 1000000L;
        g.addSpeech("老班长您好，我是小助手。", t);
        g.addSpeech("可以问我政策、办事和站内服务。", t + 800);
        check("multi-sentence full-turn echo filtered",
                g.isEcho("老班长您好，我是小助手，可以问我政策办事和站内服务", t + 3000));
        check("single-sentence echo filtered",
                g.isEcho("可以问我政策办事和站内服务", t + 4000));
        check("partial echo filtered",
                g.isEcho("我是小助手可以问我政策", t + 4500));
        check("unrelated real question passes",
                !g.isEcho("请问社保怎么办理", t + 5000));
        check("unrelated real answer passes",
                !g.isEcho("我想办退休手续", t + 5000));
        check("real short answer not in tts passes",
                !g.isEcho("嗯。", t + 5000));
        g.noteAcceptedInput("嗯。", t + 5100);
        check("repeated short transcript filtered",
                g.isEcho("嗯。", t + 8000));
        check("repeated short after window passes",
                !g.isEcho("嗯。", t + 14000));

        EchoGuard g2 = new EchoGuard();
        g2.addSpeech("好的，再见啦", t);
        check("short tts substring echo filtered", g2.isEcho("再见", t + 2000));

        EchoGuard g3 = new EchoGuard();
        g3.addSpeech("您好，请问需要什么帮助", t);
        check("real backchannel 好 passes once", !g3.isEcho("好", t + 2000));
        g3.noteAcceptedInput("好", t + 2100);
        check("repeated backchannel filtered", g3.isEcho("好", t + 5000));

        check("echo ignored after speech window",
                !g.isEcho("老班长您好我是小助手可以问我政策办事和站内服务", t + 80000));

        EchoGuard g4 = new EchoGuard();
        g4.addSpeech("第一句旧内容", t);
        g4.addSpeech("第二句新内容", t + 35000);
        check("old speech expired from buffer", !g4.isEcho("第一句旧内容", t + 36000));
        check("new speech still matched", g4.isEcho("第二句新内容", t + 36000));
    }

    private static void wakeGuard() {
        long now = 100000L;
        check("wake ignored while tts speaking",
                WakeGuard.shouldIgnoreWake(true, 0, 0, now, 3000, 5000));
        check("wake ignored in tts tail",
                WakeGuard.shouldIgnoreWake(false, now - 2500, 0, now, 3000, 5000));
        check("wake allowed after tts tail",
                !WakeGuard.shouldIgnoreWake(false, now - 3100, 0, now, 3000, 5000));
        check("wake ignored in debounce",
                WakeGuard.shouldIgnoreWake(false, 0, now - 4500, now, 3000, 5000));
        check("wake allowed after debounce",
                !WakeGuard.shouldIgnoreWake(false, 0, now - 5100, now, 3000, 5000));
        check("wake allowed with no history",
                !WakeGuard.shouldIgnoreWake(false, 0, 0, now, 3000, 5000));

        java.util.List<String> wl = java.util.Arrays.asList("云班长", "班长");
        String n = WakeGuard.neutralizeWakeWords("老班长您好，我是云班长。可以问我政策", wl);
        check("neutralize removes 云班长", !n.contains("云班长"));
        check("neutralize preserves 老班长", n.contains("老班长") && !n.contains("老小助手"));
        check("neutralize keeps other text", n.contains("您好") && n.contains("可以问我政策"));
        check("neutralize uses neutral word", n.contains("小助手"));
        check("neutralize truth table 老班长/老小助手/退役班长/班长您好",
                "老班长，您慢走".equals(WakeGuard.neutralizeWakeWords("老班长，您慢走", wl))
                        && "老班长，去户籍地办理".equals(WakeGuard.neutralizeWakeWords("老班长，去户籍地办理", wl))
                        && "老小助手".equals(WakeGuard.neutralizeWakeWords("老小助手", wl))
                        && "退役班长".equals(WakeGuard.neutralizeWakeWords("退役班长", wl))
                        && "退役班长，您好".equals(WakeGuard.neutralizeWakeWords("退役班长，您好", wl))
                        && "副班长".equals(WakeGuard.neutralizeWakeWords("副班长", wl))
                        && "我们的班长".equals(WakeGuard.neutralizeWakeWords("我们的班长", wl))
                        && "班长您好".equals(WakeGuard.neutralizeWakeWords("班长您好", wl))
                        && "班长，您慢走".equals(WakeGuard.neutralizeWakeWords("班长，您慢走", wl)));
        check("neutralize truth table wake tokens",
                "小助手".equals(WakeGuard.neutralizeWakeWords("云班长", wl))
                        && "小助手".equals(WakeGuard.neutralizeWakeWords("班长", wl))
                        && "小助手你好".equals(WakeGuard.neutralizeWakeWords("班长你好", wl))
                        && "小助手在吗".equals(WakeGuard.neutralizeWakeWords("班长在吗", wl))
                        && "小助手。".equals(WakeGuard.neutralizeWakeWords("班长。", wl))
                        && "机器人你好".equals(WakeGuard.neutralizeWakeWords("云班长你好",
                        java.util.Arrays.asList("云班长", "小助手"))));
        check("neutralize 余款账 unchanged",
                "余款账".equals(WakeGuard.neutralizeWakeWords("余款账", wl)));
        check("neutralize mixed sentence keeps address",
                "老班长您好，我是小助手。小助手你好，小助手。".equals(WakeGuard.neutralizeWakeWords(
                        "老班长您好，我是云班长。班长你好，班长。", wl)));
        check("neutralize keeps 老班长 + 云班长 in same reply",
                "老班长，我是小助手，有事您说".equals(WakeGuard.neutralizeWakeWords(
                        "老班长，我是云班长，有事您说", wl)));
        EchoGuard echoTitle = new EchoGuard();
        echoTitle.addSpeech("老班长，您慢走", now);
        check("echo guard still filters original 老班长 speech",
                echoTitle.isEcho("老班长，您慢走", now + 100)
                        && echoTitle.isEcho("老班长", now + 200));
        check("echo guard does not filter unrelated question",
                !echoTitle.isEcho("今天天气怎么样", now + 300));
        check("neutralize null safe", "".equals(
                WakeGuard.neutralizeWakeWords(null, java.util.Arrays.asList("云班长"))));
        String n2 = WakeGuard.neutralizeWakeWords("云班长你好",
                java.util.Arrays.asList("云班长", "小助手"));
        check("neutralize avoids clashing candidate",
                !n2.contains("云班长") && !n2.contains("小助手"));
        check("neutralize leaves stop text unchanged",
                "停止播放".equals(WakeGuard.neutralizeWakeWords("停止播放", wl)));
    }

    private static void vision() {
        check("width parse w", VisionParams.parseWidth(320, 640) == 320);
        check("width parse maxWidth", VisionParams.parseWidth(null, 480) == 480);
        check("width clamp min", VisionParams.parseWidth(10, null) == 160);
        check("width clamp max", VisionParams.parseWidth(4000, null) == 960);
        check("width absent 0", VisionParams.parseWidth(null, null) == 0);
        check("quality parse", VisionParams.parseQuality(60) == 60);
        check("quality clamp low/high",
                VisionParams.parseQuality(-5) == 0 && VisionParams.parseQuality(200) == 100);
        check("scaled height 640x480->320", VisionParams.scaledHeight(640, 480, 320) == 240);
        check("scaled height 960", VisionParams.scaledHeight(640, 480, 960) == 720);
        check("scaled height invalid", VisionParams.scaledHeight(0, 480, 320) == 0);
        check("frame id format",
                "f-1000-320x240-q60-1234".equals(VisionParams.frameId(1000, 320, 240, 60, 1234)));
        check("obstacle true", Boolean.TRUE.equals(VisionParams.obstacle(300, 500)));
        check("obstacle false at threshold", Boolean.FALSE.equals(VisionParams.obstacle(500, 500)));
        check("obstacle false far", Boolean.FALSE.equals(VisionParams.obstacle(1200, 500)));
        check("obstacle null when unknown", VisionParams.obstacle(-1, 500) == null);
        check("personPresent faces>0", Boolean.TRUE.equals(VisionParams.personPresent(2)));
        check("personPresent zero", Boolean.FALSE.equals(VisionParams.personPresent(0)));
        check("personPresent unknown", VisionParams.personPresent(-1) == null);
        check("fallDetected 7/8", Boolean.TRUE.equals(VisionParams.fallDetected(7))
                && Boolean.TRUE.equals(VisionParams.fallDetected(8)));
        check("fallDetected standing", Boolean.FALSE.equals(VisionParams.fallDetected(1)));
        check("fallDetected unknown", VisionParams.fallDetected(-1) == null);
        check("fps parse/clamp", VisionParams.parseFps(5) == 5 && VisionParams.parseFps(null) == 0
                && VisionParams.parseFps(99) == 15 && VisionParams.parseFps(0) == 0);
    }

    private static void localVision() {
        check("local personPresent 0/2/null", Boolean.FALSE.equals(LocalVisionPolicy.personPresent(0))
                && Boolean.TRUE.equals(LocalVisionPolicy.personPresent(2))
                && LocalVisionPolicy.personPresent(null) == null
                && LocalVisionPolicy.personPresent(-1) == null);
        check("local faces prefer local detector",
                Integer.valueOf(2).equals(LocalVisionPolicy.chooseFaces(true, 2, -1))
                        && Integer.valueOf(0).equals(LocalVisionPolicy.chooseFaces(true, 0, 3)));
        check("local faces sdk auxiliary fallback",
                Integer.valueOf(3).equals(LocalVisionPolicy.chooseFaces(false, -1, 3)));
        check("local faces null when nothing available",
                LocalVisionPolicy.chooseFaces(false, -1, -1) == null);
        check("local source selection",
                "local_face_detector".equals(LocalVisionPolicy.chooseSource(true, -1))
                        && "sdk_face_count_aux".equals(LocalVisionPolicy.chooseSource(false, 2))
                        && "none".equals(LocalVisionPolicy.chooseSource(false, -1)));
        check("local model name", "android.media.FaceDetector".equals(LocalVisionPolicy.MODEL));
    }

    private static void sl(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ignored) {
        }
    }

    private static void replyGesture() {
        ReplyGesturePolicy.Gesture g = ReplyGesturePolicy.match("您好，欢迎光临");
        check("gesture welcome boc expression", g != null && "expression".equals(g.kind)
                && "boc_welcome".equals(g.name) && "welcome_boc".equals(g.semantic));
        g = ReplyGesturePolicy.match("欢迎");
        check("gesture generic welcome action", g != null && "action".equals(g.kind)
                && "cer_welcome".equals(g.name) && "greeting_welcome".equals(g.semantic));
        g = ReplyGesturePolicy.match("老班长您好，我是小助手");
        check("gesture greeting wave", g != null && "cer_wave".equals(g.name)
                && "greeting_wave".equals(g.semantic));
        g = ReplyGesturePolicy.match("好的，没问题");
        check("gesture affirm nod", g != null && "action".equals(g.kind)
                && "011".equals(g.name) && "affirm_nod".equals(g.semantic));
        g = ReplyGesturePolicy.match("抱歉，这个不能办");
        check("gesture negative shake", g != null && "action".equals(g.kind)
                && "037".equals(g.name) && "negative_shake".equals(g.semantic));
        g = ReplyGesturePolicy.match("别着急，我陪着您慢慢说");
        check("gesture comfort warm expression", g != null && "expression".equals(g.kind)
                && "boc_welcome".equals(g.name) && "comfort_warm".equals(g.semantic));
        g = ReplyGesturePolicy.match("别着急，慢慢来");
        check("gesture comfort calm expression", g != null && "expression".equals(g.kind)
                && "normal_1".equals(g.name) && "comfort_calm".equals(g.semantic));
        g = ReplyGesturePolicy.match("我在呢，您说");
        check("gesture attentive normal", g != null && "expression".equals(g.kind)
                && "normal_1".equals(g.name) && "attentive_normal".equals(g.semantic));
        g = ReplyGesturePolicy.match("垃圾分类一般分为四类");
        check("gesture explain think", g != null && "expression".equals(g.kind)
                && "thinking_1".equals(g.name) && "explain_think".equals(g.semantic));
        g = ReplyGesturePolicy.match("退役军人优待证要带身份证和退役证去服务站办理");
        check("gesture policy explain think2", g != null && "expression".equals(g.kind)
                && "thinking_2".equals(g.name) && "explain_policy_think".equals(g.semantic));
        g = ReplyGesturePolicy.match("谢谢您的帮助");
        check("gesture thanks nod", g != null && "011".equals(g.name));
        g = ReplyGesturePolicy.match("再见，您慢走");
        check("gesture farewell boc_goodbye", g != null && "expression".equals(g.kind)
                && "boc_goodbye".equals(g.name) && "farewell_bye".equals(g.semantic));
        check("gesture distinct semantics map to distinct ids",
                !ReplyGesturePolicy.match("好的").name.equals(ReplyGesturePolicy.match("抱歉").name)
                        && !ReplyGesturePolicy.match("老班长您好").name.equals(
                                ReplyGesturePolicy.match("垃圾分类一般分为四类").name)
                        && !ReplyGesturePolicy.match("别着急").name.equals(
                                ReplyGesturePolicy.match("垃圾分类一般分为四类").name));
        check("gesture fallback blink", "expression".equals(ReplyGesturePolicy.FALLBACK.kind)
                && "001blink".equals(ReplyGesturePolicy.FALLBACK.name)
                && "fallback_blink".equals(ReplyGesturePolicy.FALLBACK.semantic));
        check("gesture fallback rotation",
                "001blink".equals(ReplyGesturePolicy.fallback(0).name)
                        && "normal_1".equals(ReplyGesturePolicy.fallback(1).name));
        check("gesture unknown null", ReplyGesturePolicy.match("嗯。") == null);
        check("gesture farewell old sem check removed", "farewell_bye".equals(
                ReplyGesturePolicy.match("再见，慢走").semantic));
        check("gesture cooldown", !ReplyGesturePolicy.shouldFire(1000L, 1500L, 1800L)
                && ReplyGesturePolicy.shouldFire(1000L, 2800L, 1800L)
                        && ReplyGesturePolicy.shouldFire(0L, 100L, 1800L));
        check("gesture ids are real catalog ids",
                "cer_welcome".equals(ReplyGesturePolicy.WELCOME.name)
                        && "cer_wave".equals(ReplyGesturePolicy.WAVE.name)
                        && "011".equals(ReplyGesturePolicy.NOD.name)
                        && "037".equals(ReplyGesturePolicy.SHAKE.name)
                        && "normal_1".equals(ReplyGesturePolicy.COMFORT.name)
                        && "boc_welcome".equals(ReplyGesturePolicy.COMFORT_WARM.name)
                        && "thinking_1".equals(ReplyGesturePolicy.EXPLAIN.name)
                        && "thinking_2".equals(ReplyGesturePolicy.EXPLAIN_POLICY.name)
                        && "boc_goodbye".equals(ReplyGesturePolicy.FAREWELL.name)
                        && "boc_welcome".equals(ReplyGesturePolicy.WELCOME_BOC.name)
                        && "001blink".equals(ReplyGesturePolicy.FALLBACK.name));
        check("gesture suppression for failures/blocks/notices",
                ReplyGesturePolicy.isSuppressedSpeech("前面有东西挡着，我先不动")
                        && ReplyGesturePolicy.isSuppressedSpeech("电量只剩 21%，先给我充会儿电再做动作吧")
                        && ReplyGesturePolicy.isSuppressedSpeech("动作没成功，可能是地方太窄")
                        && ReplyGesturePolicy.isSuppressedSpeech("充电器插上了，我先充会儿电。")
                        && !ReplyGesturePolicy.isSuppressedSpeech("社保需要带身份证和退役证"));
        ReplyGesturePolicy.TurnGuard tg = new ReplyGesturePolicy.TurnGuard();
        long t = 100000L;
        check("turn guard first allowed", tg.allow("greeting_wave", "cer_wave", t));
        tg.record("greeting_wave", "cer_wave", t);
        check("turn guard rejects duplicate semantic", !tg.allow("greeting_wave", "cer_wave", t + 3000));
        check("turn guard rejects too fast", !tg.allow("explain_think", "thinking_1", t + 1000));
        check("turn guard allows distinct after gap", tg.allow("explain_think", "thinking_1", t + 2000));
        tg.record("explain_think", "thinking_1", t + 2000);
        check("turn guard allows third distinct after gap", tg.allow("affirm_nod", "011", t + 4000));
        tg.record("affirm_nod", "011", t + 4000);
        check("turn guard caps at 3 per turn", tg.count() == 3 && !tg.allow("negative_shake", "037", t + 20000));
        check("turn guard constants", ReplyGesturePolicy.MAX_GESTURES_PER_TURN == 3
                && ReplyGesturePolicy.TURN_MIN_GAP_MS >= 1800L);
        tg.reset();
        check("turn guard reset", tg.count() == 0 && tg.allow("negative_shake", "037", 1L));
    }

    private static void speakingAnimPolicy() {
        check("speaking anim count includes all real ids", SpeakingAnimPolicy.size() == 34);
        boolean all = true;
        java.util.Set<String> seen = new java.util.HashSet<String>();
        for (int i = 1; i <= 17; i++) {
            String id = "speakingAct" + i;
            all &= SpeakingAnimPolicy.isKnownId(id) && seen.add(id);
        }
        for (int i = 1; i <= 7; i++) {
            String id = "speaking_0001_" + i;
            all &= SpeakingAnimPolicy.isKnownId(id) && seen.add(id);
        }
        for (int i = 1; i <= 5; i++) {
            String id = "speaking_0002_" + i;
            all &= SpeakingAnimPolicy.isKnownId(id) && seen.add(id);
        }
        for (int i = 3; i <= 7; i++) {
            String id = "speaking_000" + i + "_1";
            all &= SpeakingAnimPolicy.isKnownId(id) && seen.add(id);
        }
        check("speaking anim real id set unique", all && seen.size() == 34
                && !SpeakingAnimPolicy.isKnownId("nope"));
        check("speaking anim rotates without repeat in cycle",
                !SpeakingAnimPolicy.idAt(0).equals(SpeakingAnimPolicy.idAt(1))
                        && SpeakingAnimPolicy.idAt(0).equals(SpeakingAnimPolicy.idAt(SpeakingAnimPolicy.size()))
                        && SpeakingAnimPolicy.idAt(-1).equals(
                        SpeakingAnimPolicy.idAt(SpeakingAnimPolicy.size() - 1)));
        check("speaking anim nextAfter cycle",
                SpeakingAnimPolicy.nextAfter(SpeakingAnimPolicy.idAt(0))
                        .equals(SpeakingAnimPolicy.idAt(1))
                        && SpeakingAnimPolicy.nextAfter("unknown").equals(SpeakingAnimPolicy.idAt(0)));
        check("speaking anim interval 1.2-2s",
                SpeakingAnimPolicy.INTERVAL_MS >= 1200L && SpeakingAnimPolicy.INTERVAL_MS <= 2000L);
    }

    private static void telephonyPolicy() {
        check("telephony sim state names", "SIM_STATE_READY".equals(TelephonyPolicy.simStateName(5))
                && "SIM_STATE_ABSENT".equals(TelephonyPolicy.simStateName(1))
                && "SIM_STATE_UNKNOWN".equals(TelephonyPolicy.simStateName(0)));
        check("telephony phone type names", "PHONE_TYPE_NONE".equals(TelephonyPolicy.phoneTypeName(0))
                && "PHONE_TYPE_GSM".equals(TelephonyPolicy.phoneTypeName(1)));
        check("telephony data state names", "DATA_DISCONNECTED".equals(TelephonyPolicy.dataStateName(0))
                && "DATA_CONNECTED".equals(TelephonyPolicy.dataStateName(2)));
        check("telephony call state names", "CALL_STATE_IDLE".equals(TelephonyPolicy.callStateName(0))
                && "CALL_STATE_RINGING".equals(TelephonyPolicy.callStateName(1))
                && "CALL_STATE_OFFHOOK".equals(TelephonyPolicy.callStateName(2)));
        check("telephony number validation",
                TelephonyPolicy.isValidNumber("10086")
                        && TelephonyPolicy.isValidNumber("+8613800138000")
                        && TelephonyPolicy.isValidNumber("*#06#")
                        && !TelephonyPolicy.isValidNumber("12")
                        && !TelephonyPolicy.isValidNumber("abc")
                        && !TelephonyPolicy.isValidNumber("")
                        && !TelephonyPolicy.isValidNumber(null));
        check("dial blocked no telephony",
                TelephonyPolicy.dialBlockReason(false, false, false, "10086") != null
                        && TelephonyPolicy.dialBlockReason(false, true, true, "10086").contains("蜂窝电话"));
        check("dial blocked no voice capability",
                TelephonyPolicy.dialBlockReason(true, false, true, "10086").contains("语音通话"));
        check("dial blocked no CALL_PHONE permission",
                TelephonyPolicy.dialBlockReason(true, true, false, "10086").contains("CALL_PHONE"));
        check("dial blocked invalid number",
                TelephonyPolicy.dialBlockReason(true, true, true, "abc").contains("格式"));
        check("dial allowed only all conditions met",
                TelephonyPolicy.dialBlockReason(true, true, true, "10086") == null
                        && TelephonyPolicy.dialBlockReason(true, true, true, "+8613800138000") == null);
        check("telephony service/network names",
                "STATE_IN_SERVICE".equals(TelephonyPolicy.serviceStateName(0))
                        && "STATE_POWER_OFF".equals(TelephonyPolicy.serviceStateName(3))
                        && "NETWORK_TYPE_LTE".equals(TelephonyPolicy.networkTypeName(13))
                        && "NETWORK_TYPE_LTE_CA".equals(TelephonyPolicy.networkTypeName(19)));
    }

    private static void callPolicy() {
        CallPolicy.Intent a = CallPolicy.parse("给老班长打电话");
        check("call parse 给X打电话", a.action == CallPolicy.DIAL && "老班长".equals(a.target));
        a = CallPolicy.parse("给我妈妈打电话");
        check("call parse 给我妈妈打电话", a.action == CallPolicy.DIAL && "我妈妈".equals(a.target));
        a = CallPolicy.parse("请给老班长打个电话吧");
        check("call parse polite/打个电话", a.action == CallPolicy.DIAL && "老班长".equals(a.target));
        a = CallPolicy.parse("拨打13800000001");
        check("call parse 拨打号码", a.action == CallPolicy.DIAL && "13800000001".equals(a.target));
        a = CallPolicy.parse("呼叫老班长");
        check("call parse 呼叫X", a.action == CallPolicy.DIAL && "老班长".equals(a.target));
        a = CallPolicy.parse("打电话给妈妈");
        check("call parse 打电话给X", a.action == CallPolicy.DIAL && "妈妈".equals(a.target));
        a = CallPolicy.parse("打老班长电话");
        check("call parse 打X电话", a.action == CallPolicy.DIAL && "老班长".equals(a.target));
        a = CallPolicy.parse("给13800000001打电话");
        check("call parse 给号码打电话", a.action == CallPolicy.DIAL && "13800000001".equals(a.target));
        check("call parse questions are not intents",
                CallPolicy.parse("给老班长怎么打电话").action == CallPolicy.NONE
                        && CallPolicy.parse("怎么打电话").action == CallPolicy.NONE
                        && CallPolicy.parse("如何拨打10086").action == CallPolicy.NONE
                        && CallPolicy.parse("为什么打不通").action == CallPolicy.NONE);
        check("call parse non-intents",
                CallPolicy.parse("老班长").action == CallPolicy.NONE
                        && CallPolicy.parse("打电话").action == CallPolicy.NONE
                        && CallPolicy.parse("").action == CallPolicy.NONE
                        && CallPolicy.parse(null).action == CallPolicy.NONE);
        check("call parse hangup phrases",
                CallPolicy.parse("挂断电话").action == CallPolicy.HANGUP
                        && CallPolicy.parse("结束通话").action == CallPolicy.HANGUP
                        && CallPolicy.parse("挂了").action == CallPolicy.HANGUP
                        && CallPolicy.parse("帮我挂断电话").action == CallPolicy.HANGUP
                        && CallPolicy.parse("请挂断电话").action == CallPolicy.HANGUP
                        && CallPolicy.parse("把电话挂断").action == CallPolicy.HANGUP
                        && CallPolicy.isHangupCommand("结束拨打")
                        && !CallPolicy.isHangupCommand("怎么挂断电话")
                        && !CallPolicy.isHangupCommand("老班长"));
        check("call normalize number",
                "13800000001".equals(CallPolicy.normalizeNumber("171-9991-7002"))
                        && "+8613800138000".equals(CallPolicy.normalizeNumber("+86 138 0013 8000"))
                        && "老班长".equals(CallPolicy.normalizeNumber("老班长")));
        java.util.Map<String, String> contacts = new java.util.HashMap<String, String>();
        contacts.put("老班长", "171-9991-7002");
        contacts.put("妈妈", "13800138000");
        contacts.put("坏号码", "abc");
        check("call resolve number target",
                "13800000001".equals(CallPolicy.resolveContact("13800000001", contacts)));
        check("call resolve contact exact",
                "13800000001".equals(CallPolicy.resolveContact("老班长", contacts)));
        check("call resolve contact contains",
                "13800138000".equals(CallPolicy.resolveContact("我妈妈", contacts)));
        check("call resolve contact unknown/invalid",
                CallPolicy.resolveContact("陌生人", contacts) == null
                        && CallPolicy.resolveContact("坏号码", contacts) == null
                        && CallPolicy.resolveContact("老班长", null) == null);
        check("call rules allow when empty",
                CallPolicy.ruleBlockReason("13800000001", "老班长", "", "") == null);
        check("call rules blacklist priority",
                CallPolicy.ruleBlockReason("13800000001", "老班长", "老班长", "13800000001") != null
                        && CallPolicy.ruleBlockReason("13800000001", "老班长", "老班长", "13800000001").contains("禁止"));
        check("call rules blacklist by name",
                CallPolicy.ruleBlockReason("13800000001", "老班长", "", "老班长") != null);
        check("call rules whitelist allows match",
                CallPolicy.ruleBlockReason("13800000001", "老班长", "13800000001", "") == null
                        && CallPolicy.ruleBlockReason("13800000001", "老班长", "老班长", "") == null);
        check("call rules whitelist blocks non-match",
                CallPolicy.ruleBlockReason("13800138000", "妈妈", "13800000001", "") != null
                        && CallPolicy.ruleBlockReason("13800138000", "妈妈", "13800000001", "").contains("允许"));
        check("call confirm/gateway copy",
                "正在给老班长打电话".equals(CallPolicy.confirmText("老班长"))
                        && "正在给对方打电话".equals(CallPolicy.confirmText("  "))
                        && CallPolicy.gatewayConfirmText("老班长").contains("手机网关")
                        && CallPolicy.gatewayConfirmText("老班长").contains("手机那边")
                        && CallPolicy.gatewayFallbackText("老班长", "13800000001").contains("手机网关"));
        check("call failure copy is Chinese only",
                CallPolicy.failureSpeech("bad_number", "failed").contains("号码")
                        && !CallPolicy.containsEnglishFailure(CallPolicy.failureSpeech("bad_number", "failed"))
                        && !CallPolicy.containsEnglishFailure(CallPolicy.failureSpeech("telephony_unavailable", "error"))
                        && CallPolicy.failureSpeech("voice_out_of_service", null).contains("蜂窝语音未注册")
                        && !CallPolicy.containsEnglishFailure(CallPolicy.failureSpeech("voice_out_of_service", null))
                        && !CallPolicy.containsEnglishFailure(CallPolicy.failureSpeech("permission_denied", "denied"))
                        && !CallPolicy.containsEnglishFailure(CallPolicy.failureSpeech("call_in_progress", null))
                        && !CallPolicy.containsEnglishFailure(CallPolicy.failureSpeech("hangup_failed", "exception"))
                        && !CallPolicy.containsEnglishFailure(CallPolicy.failureSpeech("gateway_failed", "timeout"))
                        && !CallPolicy.containsEnglishFailure(CallPolicy.failureSpeech("unknown", "java.lang.NullPointerException"))
                        && CallPolicy.noActiveCallText().equals(CallPolicy.failureSpeech("no_active_call", null))
                        && "这个原因可以播报".equals(CallPolicy.failureSpeech("custom", "这个原因可以播报"))
                        && CallPolicy.containsEnglishFailure("dial failed")
                        && !CallPolicy.containsEnglishFailure("没有拨号权限"));
    }

    private static void emergencyAiCall() {
        EmergencyPolicy.Trigger t = EmergencyPolicy.parse("我摔倒了");
        check("emergency trigger fall phrase", t.matched && !t.cancel && !t.explicit120);
        check("emergency trigger voice phrases",
                EmergencyPolicy.isEmergencyTrigger("救命")
                        && EmergencyPolicy.isEmergencyTrigger("快叫人")
                        && EmergencyPolicy.isEmergencyTrigger("紧急求助")
                        && EmergencyPolicy.isEmergencyTrigger("摔倒了，帮我叫人"));
        check("emergency trigger 120 explicit only",
                EmergencyPolicy.parse("打120").matched && EmergencyPolicy.parse("打120").explicit120
                        && EmergencyPolicy.parse("拨打120").explicit120
                        && EmergencyPolicy.parse("叫救护车").explicit120
                        && !EmergencyPolicy.parse("我摔倒了").explicit120);
        check("emergency questions do nothing",
                !EmergencyPolicy.isEmergencyTrigger("我摔倒了怎么办")
                        && !EmergencyPolicy.isEmergencyTrigger("摔倒了怎么处理？")
                        && !EmergencyPolicy.isEmergencyTrigger("救命是什么意思")
                        && !EmergencyPolicy.isEmergencyTrigger("为什么会摔倒"));
        check("emergency normal call not confused",
                EmergencyPolicy.parse("给老班长打电话").matched == false
                        && EmergencyPolicy.parse("给13800000001打电话").matched == false
                        && EmergencyPolicy.parse("打电话给妈妈").matched == false);
        check("emergency cancel commands",
                EmergencyPolicy.isCancelCommand("取消")
                        && EmergencyPolicy.isCancelCommand("我没事")
                        && EmergencyPolicy.isCancelCommand("不用打")
                        && EmergencyPolicy.isCancelCommand("别打电话")
                        && EmergencyPolicy.isCancelCommand("取消呼叫")
                        && !EmergencyPolicy.isCancelCommand("不用打12345")
                        && !EmergencyPolicy.isCancelCommand("取消吗"));
        check("emergency copy Chinese",
                EmergencyPolicy.countdownText(true, "张班长", 10).contains("检测到可能摔倒")
                        && EmergencyPolicy.countdownText(true, "张班长", 10).contains("10秒后给张班长打电话")
                        && EmergencyPolicy.countdownText(true, "张班长", 10).contains("取消")
                        && EmergencyPolicy.gatewayFallbackText("张班长").contains("声音在手机那边")
                        && EmergencyPolicy.noContactsText().contains("没有拨打电话")
                        && EmergencyPolicy.cancelledText().contains("已取消")
                        && EmergencyPolicy.containsConfirmWord("知道了，我马上来")
                        && !EmergencyPolicy.containsConfirmWord("你是谁")
                        && EmergencyPolicy.containsDeclineWord("不用了，我没事")
                        && !EmergencyPolicy.containsConfirmWord("不用了，我没事")
                        && !EmergencyPolicy.containsDeclineWord("知道了，我马上来")
                        && "紧急呼叫通知。您好，我是云班长的陪伴机器人。检测到M3家属可能摔倒或需要紧急帮助，请尽快联系或查看。"
                        .equals(EmergencyPolicy.renderScript("紧急呼叫通知",
                                "您好，我是{device}的陪伴机器人。检测到{contactName}可能摔倒或需要紧急帮助，请尽快联系或查看。",
                                "M3家属", "云班长")));
        java.util.List<EmergencyPolicy.Contact> raw = new java.util.ArrayList<EmergencyPolicy.Contact>();
        raw.add(new EmergencyPolicy.Contact("二号", "13800000002", 2, ""));
        raw.add(new EmergencyPolicy.Contact("一号", "13800000001", 1, ""));
        EmergencyStateMachine sm = new EmergencyStateMachine(raw, "test");
        sm.startCountdown(1000L, 10);
        check("emergency state countdown remaining",
                sm.isCountdown() && sm.remainingMs(4000L) == 7000L
                        && sm.currentContact() == null && sm.state().equals(EmergencyStateMachine.COUNTDOWN));
        check("emergency state cancel countdown", sm.cancel(5000L)
                && sm.state().equals(EmergencyStateMachine.CANCELLED) && !sm.cancel(6000L));
        sm = new EmergencyStateMachine(raw, "fall");
        sm.startCountdown(1000L, 3);
        check("emergency state timeout deadline", sm.remainingMs(4000L) == 0L);
        EmergencyPolicy.Contact c1 = sm.beginDialing(4000L);
        check("emergency state priority dialing", c1 != null && "一号".equals(c1.name)
                && "13800000001".equals(c1.number)
                && sm.state().equals(EmergencyStateMachine.DIALING) && sm.contactsTried().size() == 1);
        check("emergency state not connected before mark", !sm.connected());
        sm.markConnected(4500L);
        check("emergency state connected", sm.connected() && sm.isDialing());
        EmergencyStateMachine sm2 = new EmergencyStateMachine(raw, "fall");
        sm2.startCountdown(0L, 1);
        sm2.beginDialing(1000L);
        EmergencyPolicy.Contact c2 = sm2.onAttemptFailed(2000L);
        check("emergency state escalate next contact", c2 != null && "二号".equals(c2.name)
                && sm2.state().equals(EmergencyStateMachine.ESCALATED)
                && sm2.contactsTried().size() == 2);
        sm2.resumeDialing();
        check("emergency state resume dialing", sm2.isDialing());
        EmergencyPolicy.Contact none = sm2.onAttemptFailed(3000L);
        check("emergency state fail after all contacts", none == null
                && sm2.state().equals(EmergencyStateMachine.FAILED) && sm2.isTerminal()
                && !sm2.cancel(4000L));
        EmergencyStateMachine sm3 = new EmergencyStateMachine(raw, "test");
        sm3.startCountdown(0L, 1);
        sm3.beginDialing(1000L);
        sm3.markConnected(1500L);
        sm3.markAiSpoken("好的马上来");
        sm3.markCompleted(2500L, "ai_script_spoken");
        check("emergency state ai spoken/completed", sm3.aiSpoken()
                && "好的马上来".equals(sm3.transcript())
                && sm3.state().equals(EmergencyStateMachine.COMPLETED)
                && "ai_script_spoken".equals(sm3.summary()));
        check("emergency state no contacts fails", new EmergencyStateMachine(null, "test").beginDialing(1L) == null);
        check("call route priority truth table",
                "native".equals(CallRoutePolicy.choose(true, true, true))
                        && "bridge".equals(CallRoutePolicy.choose(false, true, true))
                        && "gateway".equals(CallRoutePolicy.choose(false, false, true))
                        && "none".equals(CallRoutePolicy.choose(false, false, false))
                        && "phone_gateway_audio_on_phone".equals(CallRoutePolicy.routeNote("gateway")));
        byte[] pcm = new byte[640];
        for (int i = 0; i < 320; i++) {
            short v = (short) ((i % 2 == 0) ? 1000 : -1000);
            pcm[i * 2] = (byte) (v & 0xff);
            pcm[i * 2 + 1] = (byte) ((v >> 8) & 0xff);
        }
        byte[] enc = AudioFrameCodec.encode(pcm);
        check("audio frame encode header", enc.length == 642
                && (enc[0] & 0xff) == 0x02 && (enc[1] & 0xff) == 0x80);
        AudioFrameCodec.Decoder dec = new AudioFrameCodec.Decoder();
        dec.append(java.util.Arrays.copyOfRange(enc, 0, 100));
        check("audio frame decoder partial null", dec.next() == null && dec.buffered() == 100);
        dec.append(java.util.Arrays.copyOfRange(enc, 100, enc.length));
        byte[] out = dec.next();
        check("audio frame decoder roundtrip", out != null && out.length == 640
                && out[0] == pcm[0] && out[639] == pcm[639] && dec.next() == null
                && AudioFrameCodec.rms(out) > 900 && AudioFrameCodec.rms(new byte[0]) == 0.0);
        AudioFrameCodec.Decoder bad = new AudioFrameCodec.Decoder();
        bad.append(new byte[]{0x7f, (byte) 0xff, 1, 2});
        check("audio frame malformed reset", bad.next() == null && bad.malformed == 1
                && bad.buffered() == 0);
        byte[] up48 = PcmResampler.resample16kTo48k(pcm);
        check("pcm 16k to 48k triple", up48.length == pcm.length * 3);
        byte[] ramp = new byte[8];
        short[] vals = {0, 100, 200, 300};
        for (int i = 0; i < vals.length; i++) {
            ramp[i * 2] = (byte) (vals[i] & 0xff);
            ramp[i * 2 + 1] = (byte) ((vals[i] >> 8) & 0xff);
        }
        byte[] up = PcmResampler.resampleMono(ramp, 16000, 48000);
        int mid = (short) (((up[3] & 0xff) << 8) | (up[2] & 0xff));
        int last = (short) (((up[up.length - 1] & 0xff) << 8) | (up[up.length - 2] & 0xff));
        check("pcm resample interpolation", up.length == 24 && mid >= 30 && mid <= 40 && last == 300);
        byte[] stereo = new byte[8];
        short[] l = {100, 300};
        short[] r = {300, 500};
        for (int i = 0; i < 2; i++) {
            stereo[i * 4] = (byte) (l[i] & 0xff); stereo[i * 4 + 1] = (byte) ((l[i] >> 8) & 0xff);
            stereo[i * 4 + 2] = (byte) (r[i] & 0xff); stereo[i * 4 + 3] = (byte) ((r[i] >> 8) & 0xff);
        }
        byte[] mono = PcmResampler.downmixToMono(stereo, 2);
        int m0 = (short) (((mono[1] & 0xff) << 8) | (mono[0] & 0xff));
        check("pcm downmix stereo", mono.length == 4 && m0 == 200);
    }

    private static void visionChatPolicy() {
        VisionChatPolicy.Intent i = VisionChatPolicy.parseIntent("前面有什么");
        check("vision intent general 前面有什么", i.matched && !i.targetQuery);
        check("vision intent general phrases",
                VisionChatPolicy.parseIntent("你看到什么").matched
                        && !VisionChatPolicy.parseIntent("你看到什么").targetQuery
                        && VisionChatPolicy.parseIntent("你看看这是什么").matched
                        && VisionChatPolicy.parseIntent("识别一下").matched
                        && VisionChatPolicy.parseIntent("帮我看看前面").matched
                        && VisionChatPolicy.parseIntent("你看得见什么").matched);
        VisionChatPolicy.Intent t = VisionChatPolicy.parseIntent("前面有没有手机支架");
        check("vision intent target 手机支架", t.matched && t.targetQuery
                && "手机支架".equals(t.target));
        VisionChatPolicy.Intent t2 = VisionChatPolicy.parseIntent("你能看见手机支架吗");
        check("vision intent target question", t2.matched && t2.targetQuery
                && "手机支架".equals(t2.target));
        VisionChatPolicy.Intent t3 = VisionChatPolicy.parseIntent("前面有杯子吗");
        check("vision intent target cup", t3.matched && t3.targetQuery && "杯子".equals(t3.target));
        VisionChatPolicy.Intent t4 = VisionChatPolicy.parseIntent("前面有没有屏幕");
        check("vision intent target screen", t4.matched && t4.targetQuery && "屏幕".equals(t4.target));
        check("vision intent ignores unrelated",
                !VisionChatPolicy.parseIntent("给老班长打电话").matched
                        && !VisionChatPolicy.parseIntent("我摔倒了").matched
                        && !VisionChatPolicy.parseIntent("往前走两步").matched
                        && !VisionChatPolicy.parseIntent("").matched
                        && !VisionChatPolicy.parseIntent(null).matched);
        check("vision chinese label mapping",
                "键盘".equals(VisionChatPolicy.zhName("keyboard"))
                        && "杯子".equals(VisionChatPolicy.zhName("cup"))
                        && "屏幕".equals(VisionChatPolicy.zhName("tv"))
                        && "手机".equals(VisionChatPolicy.zhName("cell phone"))
                        && "笔记本电脑".equals(VisionChatPolicy.zhName("laptop"))
                        && "狗".equals(VisionChatPolicy.zhName("dog"))
                        && "手机支架".equals(VisionChatPolicy.zhName("phone_stand"))
                        && "custom".equals(VisionChatPolicy.zhName("custom")));
        VisionChatPolicy.Intent self1 = VisionChatPolicy.parseIntent("你能看见我吗");
        VisionChatPolicy.Intent self2 = VisionChatPolicy.parseIntent("你能看到我吗");
        VisionChatPolicy.Intent self3 = VisionChatPolicy.parseIntent("看得见我吗");
        check("vision intent see-me target 我",
                self1.matched && self1.targetQuery && "我".equals(self1.target)
                        && self2.matched && self2.targetQuery && "我".equals(self2.target)
                        && self3.matched && self3.targetQuery && "我".equals(self3.target));
        java.util.List<VisionChatPolicy.Detection> personDets =
                new java.util.ArrayList<VisionChatPolicy.Detection>();
        personDets.add(new VisionChatPolicy.Detection("person", 0.90, 100, 200, true));
        personDets.add(new VisionChatPolicy.Detection("keyboard", 0.70, 320, 240, true));
        String seeHit = VisionChatPolicy.formatReply(personDets, 640, true, "我", 1500);
        check("vision see-me hit natural reply",
                seeHit.startsWith("看见你了，画面里看到人（90%，左边）")
                        && seeHit.contains("键盘") && seeHit.contains("红外距离约1500毫米")
                        && !seeHit.contains("没看见"));
        java.util.List<VisionChatPolicy.Detection> missDets =
                new java.util.ArrayList<VisionChatPolicy.Detection>();
        missDets.add(new VisionChatPolicy.Detection("keyboard", 0.92, 320, 240, true));
        missDets.add(new VisionChatPolicy.Detection("cup", 0.81, 560, 300, true));
        missDets.add(new VisionChatPolicy.Detection("tv", 0.75, 100, 120, true));
        String seeMiss = VisionChatPolicy.formatReply(missDets, 640, true, "我", 1500);
        check("vision see-me miss honest",
                seeMiss.contains("没看见你") && !seeMiss.contains("看见你了")
                        && seeMiss.contains("键盘（92%，中间）"));
        String seeNone = VisionChatPolicy.formatReply(
                new java.util.ArrayList<VisionChatPolicy.Detection>(), 640, true, "我", -1);
        check("vision see-me empty honest",
                seeNone.contains("没看见你") && seeNone.contains("没有看到"));
        java.util.List<VisionChatPolicy.Detection> lowSelf =
                new java.util.ArrayList<VisionChatPolicy.Detection>();
        lowSelf.add(new VisionChatPolicy.Detection("person", 0.10, 100, 200, true));
        String seeLow = VisionChatPolicy.formatReply(lowSelf, 640, true, "我", -1);
        check("vision see-me low-conf honest",
                seeLow.contains("没太看清") && seeLow.contains("没看见你"));
        java.util.List<VisionChatPolicy.Detection> stand =
                new java.util.ArrayList<VisionChatPolicy.Detection>();
        stand.add(new VisionChatPolicy.Detection("phone_stand", 0.77, 320, 200, true));
        String standReply = VisionChatPolicy.formatReply(stand, 640, true, "手机支架", -1);
        check("vision phone_stand label found",
                standReply.startsWith("看到了手机支架（77%，中间）"));
        java.util.List<VisionChatPolicy.Detection> phoneOnly =
                new java.util.ArrayList<VisionChatPolicy.Detection>();
        phoneOnly.add(new VisionChatPolicy.Detection("cell phone", 0.88, 320, 200, true));
        check("vision phone_stand not matched by 手机",
                VisionChatPolicy.formatReply(phoneOnly, 640, true, "手机支架", -1)
                        .contains("没有识别到手机支架")
                        && !VisionChatPolicy.formatReply(phoneOnly, 640, true, "手机支架", -1)
                        .contains("看到了手机（"));
        check("vision capture gate privacy/call/throttle",
                "privacy".equals(VisionChatPolicy.captureBlockReason(true, false, 0L, 1000L))
                        && "call_active".equals(VisionChatPolicy.captureBlockReason(false, true, 0L, 1000L))
                        && "throttled".equals(VisionChatPolicy.captureBlockReason(false, false, 1000L, 3999L))
                        && "".equals(VisionChatPolicy.captureBlockReason(false, false, 1000L, 4000L))
                        && "".equals(VisionChatPolicy.captureBlockReason(false, false, 0L, 100L)));
        java.util.List<VisionChatPolicy.Detection> dets = new java.util.ArrayList<VisionChatPolicy.Detection>();
        dets.add(new VisionChatPolicy.Detection("keyboard", 0.92, 320, 240, true));
        dets.add(new VisionChatPolicy.Detection("cup", 0.81, 560, 300, true));
        dets.add(new VisionChatPolicy.Detection("tv", 0.75, 100, 120, true));
        String general = VisionChatPolicy.formatReply(dets, 640, false, "", 1500);
        check("vision general reply labels/conf/position",
                general.contains("键盘（92%，中间）")
                        && general.contains("杯子（81%，右边）")
                        && general.contains("屏幕（75%，左边）")
                        && general.contains("红外距离约1500毫米"));
        check("vision target stand honest not matched",
                VisionChatPolicy.formatReply(dets, 640, true, "手机支架", -1)
                        .contains("没有识别到手机支架")
                        && VisionChatPolicy.formatReply(dets, 640, true, "手机支架", -1).contains("键盘")
                        && !VisionChatPolicy.formatReply(dets, 640, true, "手机支架", -1).contains("看到了手机"));
        java.util.List<VisionChatPolicy.Detection> phone = new java.util.ArrayList<VisionChatPolicy.Detection>();
        phone.add(new VisionChatPolicy.Detection("cell phone", 0.88, 320, 200, true));
        check("vision target phone found",
                VisionChatPolicy.formatReply(phone, 640, true, "手机", -1).startsWith("看到了手机（88%"));
        check("vision target cup found",
                VisionChatPolicy.formatReply(dets, 640, true, "杯子", -1).startsWith("看到了杯子（81%"));
        java.util.List<VisionChatPolicy.Detection> low = new java.util.ArrayList<VisionChatPolicy.Detection>();
        low.add(new VisionChatPolicy.Detection("cup", 0.12, 320, 200, true));
        check("vision low confidence honest",
                VisionChatPolicy.formatReply(low, 640, false, "", -1).contains("没太看清"));
        check("vision no detections honest",
                VisionChatPolicy.formatReply(new java.util.ArrayList<VisionChatPolicy.Detection>(),
                        640, false, "", -1).contains("没有看到"));
        check("vision error speech chinese",
                VisionChatPolicy.errorSpeech(404, "http_404").contains("视觉服务暂时不可用")
                        && VisionChatPolicy.errorSpeech(0, "timeout").contains("超时")
                        && VisionChatPolicy.errorSpeech(401, "http_401").contains("鉴权")
                        && VisionChatPolicy.errorSpeech(0, "network_error").contains("连不上"));
    }

    private static void channelWaitPolicy() {
        ChannelWaitPolicy.Probe ready = new ChannelWaitPolicy.Probe() {
            @Override
            public boolean isConnected() {
                return true;
            }

            @Override
            public void sleep(long ms) {
            }
        };
        ChannelWaitPolicy.Result r0 = ChannelWaitPolicy.awaitConnected(ready, 1500);
        check("channel wait connected immediate",
                r0.connected && r0.waits == 0 && r0.waitedMs == 0);
        final int[] sleeps = {0};
        final boolean[] up = {false};
        ChannelWaitPolicy.Probe flaky = new ChannelWaitPolicy.Probe() {
            @Override
            public boolean isConnected() {
                return up[0];
            }

            @Override
            public void sleep(long ms) {
                sleeps[0]++;
                if (sleeps[0] >= 3) {
                    up[0] = true;
                }
            }
        };
        ChannelWaitPolicy.Result r1 = ChannelWaitPolicy.awaitConnected(flaky, 1500);
        check("channel wait reconnect within window",
                r1.connected && r1.waits == 3 && r1.waitedMs == 300 && sleeps[0] == 3);
        final int[] downSleeps = {0};
        ChannelWaitPolicy.Probe down = new ChannelWaitPolicy.Probe() {
            @Override
            public boolean isConnected() {
                return false;
            }

            @Override
            public void sleep(long ms) {
                downSleeps[0]++;
            }
        };
        ChannelWaitPolicy.Result r2 = ChannelWaitPolicy.awaitConnected(down, 1500);
        check("channel wait offline bounded 1500ms",
                !r2.connected && r2.waits == 15 && r2.waitedMs == 1500 && downSleeps[0] == 15);
        ChannelWaitPolicy.Result r3 = ChannelWaitPolicy.awaitConnected(down, 99999);
        check("channel wait clamps max window",
                !r3.connected && r3.waitedMs == ChannelWaitPolicy.MAX_WAIT_MS
                        && r3.waits == 15);
        ChannelWaitPolicy.Result r4 = ChannelWaitPolicy.awaitConnected(down, 0);
        check("channel wait zero budget", !r4.connected && r4.waits == 0 && r4.waitedMs == 0);
        check("channel wait null probe honest",
                !ChannelWaitPolicy.awaitConnected(null, 1500).connected);
        String off = MotionPolicy.SDK_OFFLINE;
        check("sdk offline chinese message",
                "动作服务还没连上，稍等几秒再试".equals(off)
                        && !off.contains("卡住") && !off.contains("回音")
                        && !MotionPolicy.isUnsafeRawText(off)
                        && off.equals(MotionPolicy.safeMoveFailure(off))
                        && off.equals(MotionPolicy.safeActionFailure(off)));
        check("wait abort on channel drop",
                ChannelWaitPolicy.shouldAbortWait(false, false)
                        && !ChannelWaitPolicy.shouldAbortWait(true, false)
                        && !ChannelWaitPolicy.shouldAbortWait(false, true));
        String drop = MotionPolicy.MOVE_DROPPED;
        check("move drop chinese message exact",
                "动作服务刚才断开了，我已重连，稍后再让我走一次".equals(drop)
                        && !drop.contains("卡住") && !drop.contains("回音")
                        && !MotionPolicy.isUnsafeRawText(drop));
        check("drop hint depends on reconnect",
                drop.equals(MotionPolicy.moveDropHint(true))
                        && MotionPolicy.SDK_OFFLINE.equals(MotionPolicy.moveDropHint(false))
                        && MotionPolicy.ACTION_DROPPED.equals(MotionPolicy.actionDropHint(true))
                        && MotionPolicy.SDK_OFFLINE.equals(MotionPolicy.actionDropHint(false))
                        && MotionPolicy.ACTION_DROPPED.contains("断开了")
                        && MotionPolicy.ACTION_DROPPED.contains("稍后再试"));
        check("action drop not mapped to timeout",
                !MotionPolicy.ACTION_DROPPED.equals(MotionPolicy.ACTION_TIMEOUT)
                        && !drop.equals(MotionPolicy.MOVE_TIMEOUT));
    }

    private static void wifiPolicy() {
        check("wifi ssid valid boundary",
                WifiPolicy.validateSsid("HomeWiFi") == null
                        && WifiPolicy.validateSsid("12345678901234567890123456789012") == null
                        && WifiPolicy.validateSsid("123456789012345678901234567890123") != null
                        && WifiPolicy.validateSsid("我的WiFi") == null
                        && WifiPolicy.validateSsid("123456789012345678901234567890中") != null);
        check("wifi ssid rejects empty/null/whitespace/nul",
                "invalid_ssid".equals(WifiPolicy.validateSsid(null))
                        && "invalid_ssid".equals(WifiPolicy.validateSsid(""))
                        && "invalid_ssid".equals(WifiPolicy.validateSsid("   "))
                        && "invalid_ssid".equals(WifiPolicy.validateSsid("a\u0000b")));
        check("wifi open allows empty password only",
                WifiPolicy.validate("OpenNet", "", "OPEN").ok
                        && WifiPolicy.validate("OpenNet", null, "OPEN").ok
                        && !WifiPolicy.validate("OpenNet", "abc", "OPEN").ok
                        && WifiPolicy.resolveSecurity("auto", "").equals("OPEN"));
        check("wifi wpa 8-63 or 64 hex",
                WifiPolicy.validate("Home", "12345678", "WPA").ok
                        && WifiPolicy.validate("Home", "123456789012345678901234567890123456789012345678901234567890123", "WPA").ok
                        && WifiPolicy.validate("Home", "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", "WPA").ok
                        && !WifiPolicy.validate("Home", "1234567", "WPA").ok
                        && !WifiPolicy.validate("Home", "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdeg", "WPA").ok
                        && !WifiPolicy.validate("Home", "", "WPA").ok);
        check("wifi wep 5/13 or 10/26 hex",
                WifiPolicy.validate("Old", "12345", "WEP").ok
                        && WifiPolicy.validate("Old", "1234567890123", "WEP").ok
                        && WifiPolicy.validate("Old", "1234567890", "WEP").ok
                        && WifiPolicy.validate("Old", "1234567890abcdef1234567890", "WEP").ok
                        && !WifiPolicy.validate("Old", "1234", "WEP").ok
                        && !WifiPolicy.validate("Old", "12345678", "WEP").ok);
        check("wifi auto security inference",
                "OPEN".equals(WifiPolicy.resolveSecurity("auto", ""))
                        && "WPA".equals(WifiPolicy.resolveSecurity("auto", "password1"))
                        && "WEP".equals(WifiPolicy.resolveSecurity("auto", "12345"))
                        && WifiPolicy.resolveSecurity("auto", "1234") == null
                        && "WPA".equals(WifiPolicy.normalizeSecurity("wpa2"))
                        && "OPEN".equals(WifiPolicy.normalizeSecurity("none"))
                        && WifiPolicy.normalizeSecurity("wpa3-only") == null
                        && !WifiPolicy.validate("Home", "12345678", "WPA3").ok);
        check("wifi security invalid code/message",
                "invalid_security".equals(WifiPolicy.validate("Home", "12345678", "bogus").code)
                        && WifiPolicy.message("invalid_security").contains("加密方式"));
        check("wifi validation password redacted from message",
                !WifiPolicy.validate("Home", "short", "WPA").message.contains("short")
                        && !WifiPolicy.validate("Home", "secret123", "WEP").message.contains("secret123"));
        check("wifi rollback strategy",
                WifiPolicy.ROLLBACK_RESTORE_OLD.equals(WifiPolicy.rollbackStrategy(false, 5))
                        && WifiPolicy.ROLLBACK_NONE.equals(WifiPolicy.rollbackStrategy(false, -1))
                        && WifiPolicy.ROLLBACK_NONE.equals(WifiPolicy.rollbackStrategy(true, 5))
                        && WifiPolicy.shouldCleanupNewConfig(true, false)
                        && !WifiPolicy.shouldCleanupNewConfig(true, true)
                        && !WifiPolicy.shouldCleanupNewConfig(false, false));
        check("wifi redact removes secret",
                "failed pass=*** ssid=Home".equals(WifiPolicy.redact("failed pass=secret123 ssid=Home", "secret123"))
                        && "".equals(WifiPolicy.redact(null, "x"))
                        && !WifiPolicy.redact("a X b Y", "X", "Y").contains("X")
                        && !WifiPolicy.redact("a X b Y", "X", "Y").contains("Y"));
        check("wifi ipv4 little-endian",
                "".equals(WifiPolicy.formatIpv4(0))
                        && "192.168.1.101".equals(WifiPolicy.formatIpv4(0x0c00a8c0))
                        && "127.0.0.1".equals(WifiPolicy.formatIpv4(0x0100007f)));
        check("wifi ssid quote strip",
                "Home".equals(WifiPolicy.stripSsidQuotes("\"Home\""))
                        && "".equals(WifiPolicy.stripSsidQuotes("<unknown ssid>"))
                        && "".equals(WifiPolicy.stripSsidQuotes(null))
                        && "".equals(WifiPolicy.stripSsidQuotes("\"\""))
                        && "A B".equals(WifiPolicy.stripSsidQuotes("A B")));
        check("wifi capabilities secured",
                WifiPolicy.isSecuredCapabilities("[WPA2-PSK-CCMP][ESS]")
                        && WifiPolicy.isSecuredCapabilities("[WEP]")
                        && !WifiPolicy.isSecuredCapabilities("[ESS]")
                        && !WifiPolicy.isSecuredCapabilities(""));
        check("wifi config key fields",
                "\"Home\"".equals(WifiPolicy.quoteSsid("Home"))
                        && "\"pass1234\"".equals(WifiPolicy.wpaKeyField("pass1234"))
                        && "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
                        .equals(WifiPolicy.wpaKeyField("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"))
                        && "\"12345\"".equals(WifiPolicy.wepKeyField("12345"))
                        && "1234567890".equals(WifiPolicy.wepKeyField("1234567890")));
        check("wifi error mapping chinese",
                WifiPolicy.message("wifi_disabled").contains("WiFi 未开启")
                        && WifiPolicy.message("permission_denied").contains("权限")
                        && WifiPolicy.message("scan_unavailable").contains("扫描")
                        && WifiPolicy.message("connect_timeout").contains("超时")
                        && WifiPolicy.message("not_found").contains("未找到")
                        && WifiPolicy.message("bad_request").contains("格式"));
    }

    private static void wifiQrPolicy() {
        String[] phrases = {"配网", "网络配置", "连接WiFi", "连接wifi", "连接无线网",
                "扫码配网", "扫二维码配网", "扫一扫配网", "无线网配置", "配置WiFi"};
        boolean allMatched = true;
        for (String p : phrases) {
            WifiQrPolicy.Intent in = WifiQrPolicy.parseIntent(p);
            if (!in.matched || in.cancel) {
                allMatched = false;
            }
        }
        check("qr intent phrases matched", allMatched);
        check("qr intent questions rejected",
                !WifiQrPolicy.parseIntent("怎么配网").matched
                        && !WifiQrPolicy.parseIntent("如何连接WiFi").matched
                        && !WifiQrPolicy.parseIntent("你能扫码配网吗").matched
                        && !WifiQrPolicy.parseIntent("配网是什么").matched
                        && !WifiQrPolicy.parseIntent("连接WiFi可以吗？").matched
                        && !WifiQrPolicy.parseIntent("扫码配网怎么弄").matched);
        check("qr intent ignores unrelated and cancel",
                !WifiQrPolicy.parseIntent("给老班长打电话").matched
                        && !WifiQrPolicy.parseIntent("前面有什么").matched
                        && !WifiQrPolicy.parseIntent("取消").matched
                        && !WifiQrPolicy.parseIntent("取消配网").matched
                        && !WifiQrPolicy.parseIntent("").matched
                        && !WifiQrPolicy.parseIntent(null).matched);
        check("qr cancel phrases",
                WifiQrPolicy.isCancelPhrase("取消")
                        && WifiQrPolicy.isCancelPhrase("取消配网")
                        && WifiQrPolicy.isCancelPhrase("退出扫码")
                        && !WifiQrPolicy.isCancelPhrase("取消打电话")
                        && !WifiQrPolicy.isCancelPhrase(""));
        check("qr non-wifi payload rejected",
                WifiQrPolicy.parseWifiQr("https://example.com").code.equals("not_wifi")
                        && !WifiQrPolicy.parseWifiQr("https://example.com").isWifi
                        && WifiQrPolicy.parseWifiQr("https://example.com").message.contains("不是 WiFi 配网码")
                        && WifiQrPolicy.parseWifiQr("").code.equals("not_wifi")
                        && WifiQrPolicy.parseWifiQr(null).code.equals("not_wifi"));
        WifiQrPolicy.Result p1 = WifiQrPolicy.parseWifiQr(
                "WIFI:T:WPA;S:Cafe\\;Guest;P:pa\\\\ss\\;1\\:2\\,3\\\"x;H:true;;");
        String p1Pass = new String(p1.password);
        check("qr WPA escapes/hidden",
                p1.ok && p1.isWifi && "WPA".equals(p1.security)
                        && "Cafe;Guest".equals(p1.ssid)
                        && "pa\\ss;1:2,3\"x".equals(p1Pass)
                        && p1.hidden);
        p1.clearPassword();
        check("qr password cleared in memory", p1.password.length > 0 && p1.password[0] == '\0');
        WifiQrPolicy.Result p2 = WifiQrPolicy.parseWifiQr("WIFI:T:WPA2;S:Home;P:12345678;;");
        WifiQrPolicy.Result p3 = WifiQrPolicy.parseWifiQr("WIFI:T:WPA3;S:Home;P:12345678;;");
        WifiQrPolicy.Result p4 = WifiQrPolicy.parseWifiQr("WIFI:T:SAE;S:Home;P:12345678;;");
        WifiQrPolicy.Result p5 = WifiQrPolicy.parseWifiQr("WIFI:S:Home;T:WPA;P:password1;;");
        check("qr WPA2/WPA3/SAE/reordered map WPA",
                p2.ok && "WPA".equals(p2.security)
                        && p3.ok && "WPA".equals(p3.security)
                        && p4.ok && "WPA".equals(p4.security)
                        && p5.ok && "Home".equals(p5.ssid) && "WPA".equals(p5.security));
        WifiQrPolicy.Result wep = WifiQrPolicy.parseWifiQr("WIFI:T:WEP;S:Old;P:12345;;");
        WifiQrPolicy.Result open1 = WifiQrPolicy.parseWifiQr("WIFI:T:nopass;S:Open;P:;;");
        WifiQrPolicy.Result open2 = WifiQrPolicy.parseWifiQr("WIFI:T:;S:Open;P:;;");
        check("qr WEP and OPEN/nopass",
                wep.ok && "WEP".equals(wep.security) && new String(wep.password).equals("12345")
                        && open1.ok && "OPEN".equals(open1.security) && open1.password.length == 0
                        && open2.ok && "OPEN".equals(open2.security) && open2.password.length == 0);
        WifiQrPolicy.Result missS = WifiQrPolicy.parseWifiQr("WIFI:T:WPA;P:12345678;;");
        WifiQrPolicy.Result longS = WifiQrPolicy.parseWifiQr(
                "WIFI:T:WPA;S:123456789012345678901234567890123;P:12345678;;");
        WifiQrPolicy.Result shortP = WifiQrPolicy.parseWifiQr("WIFI:T:WPA;S:Home;P:short;;");
        WifiQrPolicy.Result badT = WifiQrPolicy.parseWifiQr("WIFI:T:FOO;S:Home;P:12345678;;");
        check("qr invalid forms honest",
                !missS.ok && missS.isWifi && "invalid_wifi_qr".equals(missS.code)
                        && !longS.ok && "invalid_ssid".equals(longS.code)
                        && !shortP.ok && "invalid_password".equals(shortP.code)
                        && !shortP.message.contains("short")
                        && !badT.ok && "invalid_security".equals(badT.code));
        WifiQrSessionPolicy.Session s = new WifiQrSessionPolicy.Session();
        s.start(1000L);
        check("qr session start/remaining",
                s.isScanning() && s.isActive() && s.remaining(1000L) == 75000L
                        && s.remaining(31000L) == 45000L
                        && !s.tick(75999L) && WifiQrSessionPolicy.SCANNING.equals(s.state()));
        check("qr session timeout",
                s.tick(76000L) && WifiQrSessionPolicy.TIMEOUT.equals(s.state())
                        && s.remaining(76000L) == 0L && !s.lastOk()
                        && "timeout".equals(s.lastCode()) && !s.tick(90000L));
        WifiQrSessionPolicy.Session s2 = new WifiQrSessionPolicy.Session();
        s2.start(1000L);
        check("qr session cancel",
                s2.cancel(2000L) && WifiQrSessionPolicy.CANCELLED.equals(s2.state())
                        && "cancelled".equals(s2.lastCode()) && !s2.lastOk()
                        && s2.lastMessage().contains("取消") && !s2.cancel(3000L));
        WifiQrSessionPolicy.Session s3 = new WifiQrSessionPolicy.Session();
        s3.start(1000L);
        check("qr session connecting/finish",
                s3.beginConnect(2000L) && s3.isConnecting() && s3.isActive()
                        && s3.remaining(2000L) == 0L && !s3.cancel(2500L)
                        && !s3.tick(999999L));
        s3.finish(true, "connected", "已连接 Home", 3000L);
        check("qr session success",
                WifiQrSessionPolicy.SUCCEEDED.equals(s3.state()) && s3.lastOk()
                        && "connected".equals(s3.lastCode()) && !s3.isActive());
        WifiQrSessionPolicy.Session s4 = new WifiQrSessionPolicy.Session();
        s4.start(1000L);
        check("qr session fail before connect",
                s4.failBeforeConnect("not_wifi", "不是 WiFi", 1500L)
                        && WifiQrSessionPolicy.FAILED.equals(s4.state())
                        && !s4.lastOk() && !s4.failBeforeConnect("x", "y", 1600L));
    }

    private static void chatResilience() {
        check("ambient filler 嗯/嗯嗯/哎/对/好的",
                ChatResiliencePolicy.isAmbientFiller("嗯")
                        && ChatResiliencePolicy.isAmbientFiller("嗯嗯")
                        && ChatResiliencePolicy.isAmbientFiller("哎")
                        && ChatResiliencePolicy.isAmbientFiller("对")
                        && ChatResiliencePolicy.isAmbientFiller("好的"));
        check("formal questions not filler",
                !ChatResiliencePolicy.isAmbientFiller("你好")
                        && !ChatResiliencePolicy.isAmbientFiller("社保怎么办理")
                        && !ChatResiliencePolicy.isAmbientFiller("嗯，社保怎么办理")
                        && !ChatResiliencePolicy.isAmbientFiller("嗯？"));
        check("first token timeout 12s",
                !ChatResiliencePolicy.isStreamTimedOut(11000L, false)
                        && ChatResiliencePolicy.isStreamTimedOut(12000L, false));
        check("total turn timeout 40s",
                !ChatResiliencePolicy.isStreamTimedOut(39000L, true)
                        && ChatResiliencePolicy.isStreamTimedOut(40000L, true));
        check("timeout constants in range",
                ChatResiliencePolicy.FIRST_TOKEN_TIMEOUT_MS >= 12000L
                        && ChatResiliencePolicy.FIRST_TOKEN_TIMEOUT_MS <= 15000L
                        && ChatResiliencePolicy.TOTAL_TURN_TIMEOUT_MS >= 30000L
                        && ChatResiliencePolicy.TOTAL_TURN_TIMEOUT_MS <= 60000L);
        check("retry exactly once", ChatResiliencePolicy.canRetry(0)
                && !ChatResiliencePolicy.canRetry(1));
        check("slow network prompt",
                ChatResiliencePolicy.SLOW_NETWORK_PROMPT.contains("网络")
                        && ChatResiliencePolicy.SLOW_NETWORK_PROMPT.contains("再说一遍"));
        check("context reset voice commands",
                ChatResiliencePolicy.isContextResetCommand("重新开始")
                        && ChatResiliencePolicy.isContextResetCommand("换个话题")
                        && ChatResiliencePolicy.isContextResetCommand("清空对话")
                        && ChatResiliencePolicy.isContextResetCommand("重新聊")
                        && ChatResiliencePolicy.isContextResetCommand("我们重新开始吧"));
        check("context reset ignores formal questions",
                !ChatResiliencePolicy.isContextResetCommand("重新开始怎么办理")
                        && !ChatResiliencePolicy.isContextResetCommand("你刚才说重新开始？")
                        && !ChatResiliencePolicy.isContextResetCommand("还记得我刚才问过什么吗")
                        && !ChatResiliencePolicy.isContextResetCommand(""));
    }

    private static void motionPolicy() {
        check("motion charging block", MotionPolicy.CHARGING_BLOCK.equals(
                MotionPolicy.moveBlockReason(true, 80, 1500, 1, 25, 500))
                && MotionPolicy.CHARGING_BLOCK.equals(
                MotionPolicy.actionBlockReason(true, 80, 1, 25)));
        String low = MotionPolicy.moveBlockReason(false, 21, 1500, 1, 25, 500);
        check("motion low battery 21 blocks", low != null && low.contains("21%")
                && low.contains("先给我充会儿电再做动作吧"));
        check("motion battery boundary 25 allowed",
                MotionPolicy.moveBlockReason(false, 25, 1500, 1, 25, 500) == null
                        && MotionPolicy.moveBlockReason(false, 24, 1500, 1, 25, 500) != null);
        check("motion threshold configurable",
                MotionPolicy.moveBlockReason(false, 30, 1500, 1, 40, 500) != null
                        && MotionPolicy.moveBlockReason(false, 30, 1500, 1, 25, 500) == null);
        check("motion unknown battery allowed",
                MotionPolicy.moveBlockReason(false, -1, 1500, 1, 25, 500) == null);
        String obs = MotionPolicy.moveBlockReason(false, 80, 135, 1, 25, 500);
        check("motion obstacle 135 blocks", obs != null && obs.contains("前面有东西挡着")
                && obs.contains("平坦空地"));
        check("motion obstacle boundary",
                MotionPolicy.moveBlockReason(false, 80, 500, 1, 25, 500) == null
                        && MotionPolicy.moveBlockReason(false, 80, 0, 1, 25, 500) == null
                        && MotionPolicy.moveBlockReason(false, 80, 499, 1, 25, 500) != null);
        check("motion fallen 7/8 blocks", MotionPolicy.FALLEN_BLOCK.equals(
                MotionPolicy.moveBlockReason(false, 80, 1500, 8, 25, 500))
                && MotionPolicy.FALLEN_BLOCK.equals(
                MotionPolicy.actionBlockReason(false, 80, 7, 25)));
        check("motion unknown posture -1 never blocks",
                MotionPolicy.moveBlockReason(false, 80, 1500, -1, 25, 500) == null
                        && MotionPolicy.actionBlockReason(false, 80, -1, 25) == null);
        check("action ignores IR obstacle", MotionPolicy.actionBlockReason(false, 80, -1, 25) == null);
        check("action block low battery", MotionPolicy.actionBlockReason(false, 21, 1, 25) != null);
        check("charging allow flag default false blocks",
                MotionPolicy.CHARGING_BLOCK.equals(
                        MotionPolicy.moveBlockReason(true, 80, 1500, 1, 25, 500, false))
                        && MotionPolicy.CHARGING_BLOCK.equals(
                        MotionPolicy.actionBlockReason(true, 80, 1, 25, false)));
        check("charging allow true high battery allows action/move",
                MotionPolicy.moveBlockReason(true, 80, 1500, 1, 25, 500, true) == null
                        && MotionPolicy.actionBlockReason(true, 80, 1, 25, true) == null);
        check("charging allow true low battery still blocks",
                MotionPolicy.lowBattery(15).equals(
                        MotionPolicy.moveBlockReason(true, 15, 1500, 1, 25, 500, true))
                        && MotionPolicy.lowBattery(15).equals(
                        MotionPolicy.actionBlockReason(true, 15, 1, 25, true))
                        && MotionPolicy.lowBattery(24).equals(
                        MotionPolicy.moveBlockReason(true, 24, 1500, 1, 25, 500, true)));
        check("charging allow true fall still blocks",
                MotionPolicy.FALLEN_BLOCK.equals(
                        MotionPolicy.moveBlockReason(true, 80, 1500, 7, 25, 500, true))
                        && MotionPolicy.FALLEN_BLOCK.equals(
                        MotionPolicy.actionBlockReason(true, 80, 8, 25, true)));
        check("charging allow true obstacle still blocks move only",
                MotionPolicy.OBSTACLE_BLOCK.equals(
                        MotionPolicy.moveBlockReason(true, 80, 135, 1, 25, 500, true))
                        && MotionPolicy.actionBlockReason(true, 80, -1, 25, true) == null);
        check("charging allow true unknown battery/clear allowed",
                MotionPolicy.moveBlockReason(true, -1, 1500, 1, 25, 500, true) == null
                        && MotionPolicy.actionBlockReason(true, -1, 1, 25, true) == null
                        && MotionPolicy.moveBlockReason(true, -1, 135, 1, 25, 500, true) != null);
        check("charging false allow true/false same",
                MotionPolicy.moveBlockReason(false, 80, 1500, 1, 25, 500, true) == null
                        && MotionPolicy.moveBlockReason(false, 80, 135, 1, 25, 500, true) != null
                        && MotionPolicy.actionBlockReason(false, 80, 1, 25, true) == null);
        check("allow_charging reload semantics",
                MotionPolicy.applyAllowChargingConfig(false, true, true)
                        && !MotionPolicy.applyAllowChargingConfig(true, false, true)
                        && MotionPolicy.applyAllowChargingConfig(true, false, false)
                        && !MotionPolicy.applyAllowChargingConfig(false, true, false));
        check("allow_charging config parse defaults false",
                !MotionPolicy.parseAllowChargingMotion(false, true)
                        && !MotionPolicy.parseAllowChargingMotion(true, false)
                        && MotionPolicy.parseAllowChargingMotion(true, true));
        String[] msgs = {
                MotionPolicy.moveFailure(false, 102),
                MotionPolicy.moveFailure(true, 0),
                MotionPolicy.moveFailure(false, -2),
                MotionPolicy.moveFailure(false, -3),
                MotionPolicy.moveFailure(false, 12),
                MotionPolicy.actionFailure(false, 403),
                MotionPolicy.actionFailure(true, 0),
                MotionPolicy.actionFailure(false, -1),
                MotionPolicy.moveFailure(false, -99),
                MotionPolicy.ACTION_FAILURE
        };
        boolean safe = true;
        for (String m : msgs) {
            if (m == null || !m.matches(".*[\\u4e00-\\u9fff].*")
                    || m.toLowerCase().contains("failed")
                    || m.toLowerCase().contains("exception")
                    || m.toLowerCase().contains("error")
                    || m.toLowerCase().contains("timeout")) {
                safe = false;
            }
        }
        check("failure messages chinese never failed/exception", safe);
        check("move timeout/busy mapping",
                MotionPolicy.MOVE_TIMEOUT.equals(MotionPolicy.moveFailure(true, -1))
                        && MotionPolicy.MOVE_BUSY.equals(MotionPolicy.moveFailure(false, 102)));
        check("unsafe raw english sanitized",
                MotionPolicy.isUnsafeRawText("failed")
                        && MotionPolicy.isUnsafeRawText("java.io.IOException: boom")
                        && MotionPolicy.isUnsafeRawText("not ready")
                        && MotionPolicy.MOVE_FAILURE.equals(MotionPolicy.safeMoveFailure("failed"))
                        && MotionPolicy.ACTION_FAILURE.equals(MotionPolicy.safeActionFailure("exception"))
                        && !MotionPolicy.isUnsafeRawText("前面有东西挡着，我先不动"));
    }

    private static void batteryPolicy() {
        BatteryPolicy.State st = new BatteryPolicy.State();
        long t = 100000L;
        check("battery first sample seeds no announce",
                BatteryPolicy.updateCharging(st, true, t, 4000L) == BatteryPolicy.NO_CHANGE
                        && st.stableCharging && st.hasSample);
        check("battery charging stable no repeat",
                BatteryPolicy.updateCharging(st, true, t + 5000, 4000L) == BatteryPolicy.NO_CHANGE);
        check("battery unplug debounced",
                BatteryPolicy.updateCharging(st, false, t + 6000, 4000L) == BatteryPolicy.NO_CHANGE
                        && BatteryPolicy.updateCharging(st, false, t + 8000, 4000L) == BatteryPolicy.NO_CHANGE
                        && BatteryPolicy.updateCharging(st, false, t + 10000, 4000L) == BatteryPolicy.UNPLUGGED);
        check("battery plug debounced",
                BatteryPolicy.updateCharging(st, true, t + 11000, 4000L) == BatteryPolicy.NO_CHANGE
                        && BatteryPolicy.updateCharging(st, true, t + 15000, 4000L) == BatteryPolicy.PLUGGED);
        BatteryPolicy.State flick = new BatteryPolicy.State();
        BatteryPolicy.updateCharging(flick, false, t, 4000L);
        BatteryPolicy.updateCharging(flick, true, t + 1000, 4000L);
        check("battery charger flicker no announce",
                BatteryPolicy.updateCharging(flick, true, t + 2500, 4000L) == BatteryPolicy.NO_CHANGE
                        && BatteryPolicy.updateCharging(flick, false, t + 3000, 4000L) == BatteryPolicy.NO_CHANGE
                        && BatteryPolicy.updateCharging(flick, true, t + 4500, 4000L) == BatteryPolicy.NO_CHANGE);
        BatteryPolicy.State low = new BatteryPolicy.State();
        BatteryPolicy.updateCharging(low, false, t, 4000L);
        check("battery low remind once per discharge cycle",
                BatteryPolicy.shouldRemindLow(low, 21, 25, false)
                        && !BatteryPolicy.shouldRemindLow(low, 20, 25, false)
                        && BatteryPolicy.lowReminderText(21).contains("电量有点低（21%）")
                        && BatteryPolicy.lowReminderText(21).contains("方便的话给我充会儿电"));
        low.lowWarned = false;
        BatteryPolicy.updateCharging(low, true, t + 1000, 4000L);
        BatteryPolicy.updateCharging(low, true, t + 6000, 4000L);
        check("battery low suppressed while charging",
                !BatteryPolicy.shouldRemindLow(low, 21, 25, false) && !low.lowWarned);
        BatteryPolicy.State recharge = new BatteryPolicy.State();
        BatteryPolicy.updateCharging(recharge, false, t, 4000L);
        recharge.lowWarned = true;
        check("battery low reset after recharge",
                !BatteryPolicy.shouldRemindLow(recharge, 30, 25, false) && !recharge.lowWarned
                        && BatteryPolicy.shouldRemindLow(recharge, 22, 25, false));
        check("battery low ignored/unknown",
                !BatteryPolicy.shouldRemindLow(new BatteryPolicy.State(), 10, 25, true)
                        && !BatteryPolicy.shouldRemindLow(new BatteryPolicy.State(), -1, 25, false)
                        && BatteryPolicy.isLow(21, 25) && !BatteryPolicy.isLow(25, 25));
        check("charging texts chinese",
                BatteryPolicy.PLUGGED_TEXT.contains("充电") && BatteryPolicy.UNPLUGGED_TEXT.contains("拔掉"));
        check("voice pause truth table on battery",
                !BatteryPolicy.shouldPauseVoice(25, false)
                        && !BatteryPolicy.shouldPauseVoice(24, false)
                        && !BatteryPolicy.shouldPauseVoice(15, false)
                        && BatteryPolicy.shouldPauseVoice(14, false)
                        && BatteryPolicy.shouldPauseVoice(12, false)
                        && BatteryPolicy.shouldPauseVoice(10, false));
        check("voice charging resume truth table >=10",
                !BatteryPolicy.shouldPauseVoice(24, true)
                        && !BatteryPolicy.shouldPauseVoice(15, true)
                        && !BatteryPolicy.shouldPauseVoice(12, true)
                        && !BatteryPolicy.shouldPauseVoice(10, true)
                        && BatteryPolicy.shouldPauseVoice(9, true)
                        && BatteryPolicy.shouldPauseVoice(5, true));
        check("voice unknown battery never paused",
                !BatteryPolicy.shouldPauseVoice(-1, false)
                        && !BatteryPolicy.shouldPauseVoice(-1, true));
        check("voice pause thresholds sane",
                BatteryPolicy.VOICE_PAUSE_BELOW == 15
                        && BatteryPolicy.CHARGE_VOICE_RESUME_MIN == 10
                        && BatteryPolicy.VOICE_PAUSE_BELOW > BatteryPolicy.CHARGE_VOICE_RESUME_MIN
                        && BatteryPolicy.LOW_BATTERY_HINT == 25);
        check("low battery hint eligibility",
                BatteryPolicy.shouldHintLow(24, false)
                        && BatteryPolicy.shouldHintLow(15, false)
                        && !BatteryPolicy.shouldHintLow(25, false)
                        && !BatteryPolicy.shouldHintLow(24, true)
                        && !BatteryPolicy.shouldHintLow(12, true)
                        && !BatteryPolicy.shouldHintLow(-1, false));
        check("voice pause/resume captions chinese",
                BatteryPolicy.VOICE_PAUSED_TEXT.contains("语音暂停")
                        && BatteryPolicy.VOICE_RESUMED_TEXT.contains("语音恢复"));
    }

    private static void wakeEchoPolicy() {
        check("wake variants basic",
                WakeEchoPolicy.isWakeVariant("云班长")
                        && WakeEchoPolicy.isWakeVariant("班长")
                        && WakeEchoPolicy.isWakeVariant("小助手")
                        && WakeEchoPolicy.isWakeVariant("云班长。")
                        && WakeEchoPolicy.isWakeVariant("班长你好")
                        && WakeEchoPolicy.isWakeVariant("云班长您好"));
        check("wake variants homophones",
                WakeEchoPolicy.isWakeVariant("余款账")
                        && WakeEchoPolicy.isWakeVariant("余款账。")
                        && WakeEchoPolicy.isWakeVariant("余款长")
                        && WakeEchoPolicy.isWakeVariant("余款账你好")
                        && WakeEchoPolicy.isWakeVariant("老小助手您好")
                        && WakeEchoPolicy.isWakeVariant("小助手你好"));
        check("real questions not wake variants",
                !WakeEchoPolicy.isWakeVariant("今天天气怎么样？")
                        && !WakeEchoPolicy.isWakeVariant("社保怎么办理")
                        && !WakeEchoPolicy.isWakeVariant("班长这个怎么弄")
                        && !WakeEchoPolicy.isWakeVariant("请问优待证怎么办"));
        check("normal address terms not wake variants",
                !WakeEchoPolicy.isWakeVariant("老班长")
                        && !WakeEchoPolicy.isWakeVariant("退役班长")
                        && !WakeEchoPolicy.isWakeVariant("副班长")
                        && !WakeEchoPolicy.isWakeVariant("班长您好"));
        long now = 100000L;
        check("echo tail ignores wake variant",
                WakeEchoPolicy.shouldIgnoreEcho("余款账。", now, now - 1000, now - 2000,
                        WakeEchoPolicy.WAKE_ECHO_TAIL_MS)
                        && WakeEchoPolicy.shouldIgnoreEcho("我在", now, now - 800, now - 500,
                        WakeEchoPolicy.WAKE_ECHO_TAIL_MS)
                        && WakeEchoPolicy.shouldIgnoreEcho("你好", now, now - 500, 0,
                        WakeEchoPolicy.WAKE_ECHO_TAIL_MS));
        check("echo tail preserves real questions",
                !WakeEchoPolicy.shouldIgnoreEcho("今天天气怎么样？", now, now - 500, now - 400,
                        WakeEchoPolicy.WAKE_ECHO_TAIL_MS)
                        && !WakeEchoPolicy.shouldIgnoreEcho("社保怎么办理", now, now - 500, now - 400,
                        WakeEchoPolicy.WAKE_ECHO_TAIL_MS)
                        && !WakeEchoPolicy.shouldIgnoreEcho("几点了", now, now - 500, now - 400,
                        WakeEchoPolicy.WAKE_ECHO_TAIL_MS)
                        && !WakeEchoPolicy.shouldIgnoreEcho("打开灯", now, now - 500, now - 400,
                        WakeEchoPolicy.WAKE_ECHO_TAIL_MS)
                        && !WakeEchoPolicy.shouldIgnoreEcho("天气", now, now - 500, now - 400,
                        WakeEchoPolicy.WAKE_ECHO_TAIL_MS));
        check("echo tail ignores short pseudo fragments",
                WakeEchoPolicy.shouldIgnoreEcho("有。", now, now - 500, now - 400,
                        WakeEchoPolicy.WAKE_ECHO_TAIL_MS)
                        && WakeEchoPolicy.shouldIgnoreEcho("小助手", now, now - 500, now - 400,
                        WakeEchoPolicy.WAKE_ECHO_TAIL_MS));
        check("outside tail short text not ignored",
                !WakeEchoPolicy.shouldIgnoreEcho("你好", now, now - 10000, now - 9000,
                        WakeEchoPolicy.WAKE_ECHO_TAIL_MS)
                        && !WakeEchoPolicy.shouldIgnoreEcho("有", now, 0, 0,
                        WakeEchoPolicy.WAKE_ECHO_TAIL_MS));
        check("wake variant ignored outside tail too",
                WakeEchoPolicy.shouldIgnoreEcho("余款账", now, 0, 0,
                        WakeEchoPolicy.WAKE_ECHO_TAIL_MS));
        check("tts tail alone triggers echo ignore",
                WakeEchoPolicy.shouldIgnoreEcho("我在", now, 0, now - 1000,
                        WakeEchoPolicy.WAKE_ECHO_TAIL_MS));
    }

    private static void sdkGesturePolicy() {
        long now = 200000L;
        check("sdk offline skips", SdkGesturePolicy.shouldSkip(false, now, 0L)
                && "sdk_offline".equals(SdkGesturePolicy.skipReason(false, now, 0L)));
        check("sdk online allows", !SdkGesturePolicy.shouldSkip(true, now, 0L)
                && "".equals(SdkGesturePolicy.skipReason(true, now, 0L))
                && !SdkGesturePolicy.shouldSkip(true, now, now - 1L));
        check("sdk backoff skips", SdkGesturePolicy.shouldSkip(true, now, now + 5000L)
                && "sdk_backoff".equals(SdkGesturePolicy.skipReason(true, now, now + 5000L)));
        check("sdk reconnect clears backoff",
                SdkGesturePolicy.clearOnReconnect(false, true, now + 5000L) == 0L
                        && SdkGesturePolicy.clearOnReconnect(true, true, now + 5000L) == now + 5000L);
        check("sdk failure extends backoff",
                SdkGesturePolicy.afterFailure(now, 0L) == now + SdkGesturePolicy.BACKOFF_MS
                        && SdkGesturePolicy.afterFailure(now, now + 99999L) == now + 99999L
                        && SdkGesturePolicy.whileOffline(now, 0L) == now + SdkGesturePolicy.BACKOFF_MS);
    }

    private static void audioEvidence() {
        byte[] pcm = new byte[3200];
        for (int i = 0; i < pcm.length; i++) {
            pcm[i] = (byte) i;
        }
        byte[] wav = AudioEvidence.pcmToWav(pcm, AudioEvidence.SAMPLE_RATE, 1, 16);
        check("wav size 44+pcm", wav.length == 44 + pcm.length);
        check("wav RIFF/WAVE", wav[0] == 'R' && wav[1] == 'I' && wav[2] == 'F' && wav[3] == 'F'
                && wav[8] == 'W' && wav[9] == 'A' && wav[10] == 'V' && wav[11] == 'E');
        check("wav fmt pcm mono 16bit", (wav[20] & 0xff) == 1 && (wav[22] & 0xff) == 1
                && (wav[34] & 0xff) == 16);
        check("wav sample rate 16000", (wav[24] & 0xff) == 0x80 && (wav[25] & 0xff) == 0x3e);
        check("wav data length", (wav[40] & 0xff) == 0x80 && (wav[41] & 0xff) == 0x0c);
        check("wav pcm copied", wav[44] == pcm[0] && wav[144] == pcm[100]);
        check("duration 100ms", AudioEvidence.durationMs(3200, 16000, 1, 16) == 100);
        check("duration 0 empty", AudioEvidence.durationMs(0, 16000, 1, 16) == 0);
        check("id generated valid", AudioEvidence.validId(AudioEvidence.newId(1797350000000L, "ab12"))
                && "ask-1797350000000-ab12".equals(AudioEvidence.newId(1797350000000L, "ab12")));
        check("id rejects traversal", !AudioEvidence.validId("../etc/passwd")
                && !AudioEvidence.validId("ask-1-a/b"));
        check("id suffix sanitized", AudioEvidence.validId(AudioEvidence.newId(1L, "a/b")));
    }

    private static void commandGate() {
        check("stop priority bypasses gate", CommandGate.bypass(0) && !CommandGate.bypass(1));
        final CommandGate gate = new CommandGate();
        gate.acquire(1);
        check("gate busy after acquire", gate.isBusy());
        final java.util.List<String> order =
                java.util.Collections.synchronizedList(new java.util.ArrayList<String>());
        Thread low = new Thread(new Runnable() {
            public void run() {
                gate.acquire(3);
                order.add("low");
                gate.release(3);
            }
        });
        Thread high = new Thread(new Runnable() {
            public void run() {
                gate.acquire(1);
                order.add("high");
                gate.release(1);
            }
        });
        low.start();
        sl(60);
        high.start();
        sl(150);
        check("waiters blocked while held", gate.queued() == 2 && order.isEmpty());
        gate.release(1);
        sl(300);
        check("priority waiter first", order.size() == 2 && "high".equals(order.get(0))
                && "low".equals(order.get(1)));
        check("gate released", !gate.isBusy());

        final CommandGate g2 = new CommandGate();
        g2.acquire(1);
        final java.util.List<String> order2 =
                java.util.Collections.synchronizedList(new java.util.ArrayList<String>());
        Thread a = new Thread(new Runnable() {
            public void run() {
                g2.acquire(2);
                order2.add("a");
                g2.release(2);
            }
        });
        Thread b = new Thread(new Runnable() {
            public void run() {
                g2.acquire(2);
                order2.add("b");
                g2.release(2);
            }
        });
        a.start();
        sl(60);
        b.start();
        sl(150);
        g2.release(1);
        sl(300);
        check("same priority FIFO", order2.size() == 2 && "a".equals(order2.get(0))
                && "b".equals(order2.get(1)));

        final CommandGate g3 = new CommandGate();
        g3.acquire(1);
        long t0 = System.currentTimeMillis();
        g3.acquire(0);
        g3.release(0);
        check("priority0 non-blocking while held",
                System.currentTimeMillis() - t0 < 100 && g3.isBusy());
        g3.release(1);
        check("held gate releases after bypass", !g3.isBusy());
    }

    private static void logRing() {
        long t = 7000L;
        for (int i = 0; i < JobStore.LOG_MAX + 10; i++) {
            JobStore.log("s9", "st" + i, "c" + i, "say", true, "ok", i, t + i);
        }
        List<String> recent = JobStore.recentLog(5);
        check("log ring size", recent.size() == 5);
        check("log line has structured ids",
                recent.get(4).contains("session=s9") && recent.get(4).contains("step=")
                        && recent.get(4).contains("call="));
    }
}
