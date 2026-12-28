package com.ubt.companion.job;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/** Frozen P0 tool catalog (contract §4). Pure Java so it can be unit-tested off-device. */
public final class ToolCatalog {

    public static final class Spec {
        public final String name;
        public final String risk;
        public final boolean requiresApproval;
        public final boolean mutating;
        public final boolean motionPreflight;

        Spec(String name, String risk, boolean requiresApproval, boolean mutating, boolean motionPreflight) {
            this.name = name;
            this.risk = risk;
            this.requiresApproval = requiresApproval;
            this.mutating = mutating;
            this.motionPreflight = motionPreflight;
        }
    }

    private static final Map<String, Spec> MAP = new LinkedHashMap<String, Spec>();

    static {
        add("see", "low", false, false, false);
        add("find", "low", false, false, false);
        add("who_is_there", "low", false, false, false);
        add("distance", "low", false, false, false);
        add("say", "low", false, true, false);
        add("ask", "medium", false, true, false);
        add("gesture", "medium", false, true, true);
        add("expression", "low", false, true, false);
        add("move", "medium", false, true, true);
        add("turn_to_bearing", "medium", false, true, true);
        add("stop", "low", false, true, false);
        add("get_state", "low", false, false, false);
        add("log", "low", false, true, false);
        add("notify", "high", true, true, false);
        add("wait", "low", false, true, false);
    }

    private static void add(String name, String risk, boolean approval, boolean mutating, boolean motion) {
        MAP.put(name, new Spec(name, risk, approval, mutating, motion));
    }

    private ToolCatalog() {
    }

    public static Spec spec(String name) {
        return name == null ? null : MAP.get(name.trim());
    }

    public static Map<String, Spec> all() {
        return Collections.unmodifiableMap(MAP);
    }

    public static int size() {
        return MAP.size();
    }
}
