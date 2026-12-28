package com.ubt.companion;

import com.ubt.companion.job.ActionAckPolicy;

import org.json.JSONObject;

import java.util.HashMap;
import java.util.Map;

/** Official Alpha Mini SDK result codes (alphamini 1.2.0). */
public final class SdkErrors {
    private static final Map<Long, String> M = new HashMap<Long, String>();

    static {
        M.put(100L, "请求参数错误, 请升级系统");
        M.put(101L, "操作未授权，请稍后再试");
        M.put(102L, "悟空忙碌中，请稍后再试");
        M.put(103L, "系统错误，请升级系统");
        M.put(104L, "悟空忙碌中，请稍后再试");
        M.put(105L, "悟空忙碌中，请稍后再试");
        M.put(106L, "悟空忙碌中，请稍后再试");
        M.put(107L, "系统错误，请升级系统");
        M.put(108L, "系统错误，请升级系统");
        M.put(109L, "系统错误，请升级系统");
        M.put(110L, "系统错误，请升级系统");
        M.put(400L, "请求参数错误, 请升级系统");
        M.put(401L, "操作未授权，请稍后再试");
        M.put(403L, "悟空忙碌中，请稍后再试");
        M.put(404L, "系统错误，请升级系统");
        M.put(408L, "悟空忙碌中，请稍后再试");
        M.put(409L, "悟空忙碌中，请稍后再试");
        M.put(500L, "悟空忙碌中，请稍后再试");
        M.put(501L, "系统错误，请升级系统");
        M.put(504L, "系统错误，请升级系统");
        M.put(1006L, "系统错误，请升级系统");
        M.put(1007L, "系统错误，请升级系统");
        M.put(-61L, "该账户已欠费");
        M.put(-64L, "该账户已冻结");
        M.put(-81L, "已开启隐私模式，无法使用该功能");
        M.put(-92L, "已开启隐私模式，无法使用该功能");
        M.put(-1L, "机器人站起失败");
        M.put(-2L, "悟空电量低,请充电后再来点击吧");
        M.put(-3L, "悟空跌倒了，请扶起悟空再试吧");
        M.put(-4L, "悟空正在视频监控中，请稍后再试。");
        M.put(-5L, "悟空正在通话中，请通话结束后再试");
        M.put(-7L, "悟空正在升级中，等我升级完在试吧");
        M.put(-8L, "悟空正在做高难度动作，等他做完再来试试吧");
        M.put(-9L, "悟空还没绑定,请在手机上绑定他吧");
        M.put(1001L, "悟空忙碌中，请稍后再试");
        M.put(1002L, "网络错误，请稍后再试");
        M.put(1003L, "TTS内容为空，合成失败");
        M.put(1004L, "播放失败，音频资源已失效");
        M.put(1005L, "音频为空，请选择音效");
        M.put(0L, "音频为空，请选择音效");
        M.put(1101L, "悟空忙碌中，请稍后再试");
        M.put(1102L, "网络错误，请稍后再试");
        M.put(1103L, "TTS内容为空，合成失败");
        M.put(1104L, "播放失败，音频资源已失效");
        M.put(1201L, "为检测到人脸，请看着悟空的眼睛，不要晃动");
        M.put(1202L, "你已经录入过人脸信息");
        M.put(1203L, "人脸信息数量已达到上限，请在APP悟空好友中删除人脸后再试");
        M.put(1204L, "人脸信息数量已达到上限，请在APP悟空好友中删除人脸后再试");
        M.put(1205L, "悟空正在录入人脸信息，请稍后再试");
        M.put(1206L, "检测到的人脸过多，请稍后再试");
        M.put(1207L, "人脸录入被打断，请稍后再试");
        M.put(1208L, "悟空电量低，无法添加新的好友");
        M.put(1209L, "网络错误，请稍后再试");
        M.put(1210L, "悟空忙碌中，请稍后再试");
        M.put(1211L, "悟空正在绘本阅读，请稍后再试");
        M.put(1212L, "悟空正处于监控中，请稍后再试");
        M.put(1213L, "悟空正在通话中，请稍后再试");
        M.put(1214L, "网络错误，请稍后再试");
        M.put(1215L, "摄像头启动失败，请重试一下");
        M.put(1216L, "摄像头好像被遮挡了，请移开遮挡物再试试");
        M.put(1217L, "识别超时");
        M.put(1301L, "悟空忙碌中，请稍后再试");
        M.put(1302L, "悟空忙碌中，请稍后再试");
        M.put(1304L, "机器人舵机出现故障");
        M.put(1305L, "机器人舵机自我保护");
        M.put(1306L, "缺少文件，请升级系统");
        M.put(1307L, "数据异常，请升级系统");
        M.put(1308L, "数据异常，请升级系统");
        M.put(1309L, "数据异常，请升级系统");
        M.put(1310L, "数据异常，请升级系统");
        M.put(1311L, "动作正在下载中，请稍后再试");
        M.put(1312L, "执行新动作被中断");
        M.put(1313L, "动作stop中断");
        M.put(1314L, "动作stop中断");
        M.put(1315L, "动作stop中断");
        M.put(1401L, "动作stop中断");
        M.put(1402L, "机器人舵机出现故障");
        M.put(1403L, "机器人舵机自我保护");
        M.put(1404L, "执行新动作被中断");
        M.put(1405L, "缺少文件，请升级系统");
        M.put(1406L, "数据异常，请升级系统");
        M.put(1407L, "数据异常，请升级系统");
        M.put(1408L, "数据异常，请升级系统");
        M.put(1409L, "数据异常，请升级系统");
        M.put(1410L, "动作正在下载中，请稍后再试");
        M.put(1411L, "缺少文件，请升级系统");
        M.put(1412L, "缺少文件，请升级系统");
        M.put(1413L, "数据异常，请升级系统");
        M.put(1414L, "数据异常，请升级系统");
        M.put(1415L, "数据异常，请升级系统");
        M.put(1416L, "悟空忙碌中，请稍后再试");
        M.put(1417L, "数据异常，请升级系统");
    }

    private SdkErrors() {
    }

    public static JSONObject of(long code) {
        if (code == ActionAckPolicy.TIMEOUT_CODE) {
            return error("robot_timeout", "机器人未在时限内回执（超时）",
                    "请稍候查看机器人状态，不要立即重复下发", false);
        }
        if (code == 0) {
            return ok("成功");
        }
        if (code == 1) {
            return ok("熟人已识别");
        }
        String msg = M.get(code);
        if (msg == null || msg.trim().isEmpty()) {
            msg = "设备返回错误 " + code;
        }
        return error(String.valueOf(code), msg, hint(msg, code), retryable(msg, code));
    }

    private static String hint(String msg, long code) {
        if (msg.contains("忙碌")) return "稍后重试，或先停止实时语音/音乐";
        if (msg.contains("系统错误") || msg.contains("升级")) return "重启或升级系统后再试";
        if (msg.contains("电量")) return "先充电，电量恢复后再试";
        if (msg.contains("隐私")) return "先关闭隐私模式";
        if (msg.contains("网络")) return "检查网络连接后重试";
        if (msg.contains("舵机")) return "检查机器人姿态与关节，必要时重启";
        if (msg.contains("跌倒")) return "先扶起机器人";
        if (msg.contains("中断")) return "重新发起动作";
        if (msg.contains("人脸") || msg.contains("摄像头") || msg.contains("识别超时")) {
            return "正对镜头、光线充足后重试";
        }
        if (msg.contains("欠费") || msg.contains("冻结")) return "联系管理员处理账户";
        return "稍后重试或联系管理员";
    }

    private static boolean retryable(String msg, long code) {
        if (code == 403 || code == 409 || code == 500 || code == 501
                || code == 102 || code == 104 || code == 105 || code == 106
                || code == 1001 || code == 1101 || code == 1210 || code == 1301 || code == 1302
                || code == 1416) {
            return true;
        }
        if (msg.contains("忙碌") || msg.contains("网络")) return true;
        return false;
    }

    public static JSONObject ok(String message) {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", true);
            o.put("message", message);
        } catch (Exception ignored) {
        }
        return o;
    }

    public static JSONObject error(String code, String message, String hint, boolean retryable) {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", false);
            o.put("code", code);
            o.put("message", message);
            o.put("hint", hint);
            o.put("retryable", retryable);
        } catch (Exception ignored) {
        }
        return o;
    }

    public static JSONObject error(String code, String message, String hint) {
        return error(code, message, hint, true);
    }
}
