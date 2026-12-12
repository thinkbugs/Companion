<template>
  <div class="flow-list" :class="{ nested: depth > 0 }">
    <div v-for="(node, idx) in nodes" :key="node.id" class="flow-node" :class="`t-${node.type}`">
      <div class="node-head">
        <el-select :model-value="node.type" size="small" style="width: 120px" @change="(v) => changeType(node, v)">
          <el-option v-for="t in nodeTypes" :key="t.value" :label="t.label" :value="t.value" />
        </el-select>
        <span class="node-index">#{{ idx + 1 }}</span>
        <div class="spacer"></div>
        <el-button size="small" text :disabled="idx === 0" @click="move(node, -1)">上移</el-button>
        <el-button size="small" text :disabled="idx === nodes.length - 1" @click="move(node, 1)">下移</el-button>
        <el-button size="small" text type="danger" @click="remove(node)">删除</el-button>
      </div>

      <div v-if="node.type === 'say'" class="node-body">
        <el-input v-model="node.text" type="textarea" :rows="2" placeholder="播报文本，按角色音色朗读" />
      </div>

      <div v-else-if="node.type === 'action'" class="node-body grid grid-2">
        <el-select :model-value="node.actionId" filterable placeholder="选择动作" style="width: 100%" @change="(v) => pickAction(node, v)">
          <el-option-group v-for="g in actionGroups" :key="g.name" :label="g.name">
            <el-option v-for="a in g.items" :key="a.id" :label="`${a.displayName} · ${a.sourceType === 'robot_builtin' ? a.actionId : a.name}`" :value="a.sourceType === 'robot_builtin' ? a.actionId : a.name" />
          </el-option-group>
        </el-select>
        <div class="muted" style="font-size: 12px; align-self: center">{{ node.actionType === 'ubx' ? 'UBX 自定义动作' : '机器人内置动作' }}</div>
      </div>

      <div v-else-if="node.type === 'condition'" class="node-body">
        <div class="grid grid-3">
          <el-input v-model="node.field" placeholder="字段，如 input.familiar" />
          <el-select v-model="node.op" style="width: 100%">
            <el-option v-for="op in operators" :key="op.value" :label="op.label" :value="op.value" />
          </el-select>
          <el-input v-model="node.value" placeholder="比较值" />
        </div>
        <div class="branches">
          <div class="branch">
            <div class="branch-head"><b>条件成立</b><el-button size="small" text @click="addChild(node, 'then')">+ 添加节点</el-button></div>
            <FlowEditor :nodes="node.then || []" :depth="depth + 1" :actions="actions" @change="$emit('change')" />
          </div>
          <div class="branch">
            <div class="branch-head"><b>否则</b><el-button size="small" text @click="addChild(node, 'else')">+ 添加节点</el-button></div>
            <FlowEditor :nodes="node.else || []" :depth="depth + 1" :actions="actions" @change="$emit('change')" />
          </div>
        </div>
      </div>

      <div v-else-if="node.type === 'expression'" class="node-body grid-2">
        <el-select v-model="node.expressionKey" filterable placeholder="选择内置表情" style="width: 100%" @change="(v) => pickExpression(node, v)">
          <el-option-group v-for="g in expressionGroups" :key="g.name" :label="g.name">
            <el-option v-for="e in g.items" :key="e.id" :label="`${e.name} · ${e.expressionKey}`" :value="e.expressionKey" />
          </el-option-group>
        </el-select>
        <div class="muted" style="font-size: 12px; align-self: center">Mini SDK 内置表情</div>
      </div>

      <div v-else-if="node.type === 'audio'" class="node-body grid-2">
        <el-select v-model="node.audioId" filterable placeholder="选择音乐/音频" style="width: 100%" @change="(v) => pickAudio(node, v)">
          <el-option v-for="a in audios" :key="a.id" :label="`${a.title} · ${(a.durationMs / 1000).toFixed(1)}s`" :value="a.id" />
        </el-select>
        <div class="muted" style="font-size: 12px; align-self: center">Mini 通过在线音频播放</div>
      </div>

      <div v-else-if="node.type === 'wait'" class="node-body">
        <el-input-number v-model="node.ms" :min="0" :max="5000" :step="100" /> <span class="muted" style="font-size: 12px">毫秒，单步最多 5 秒</span>
      </div>

      <div v-else-if="node.type === 'screen'" class="node-body grid grid-2">
        <el-select v-model="node.ui" style="width: 100%">
          <el-option label="欢迎" value="welcome" /><el-option label="二维码" value="qr" /><el-option label="呼吸光晕" value="breathing" />
          <el-option label="红色警报" value="alert" /><el-option label="普通提示" value="notice" />
        </el-select>
        <el-input v-model="node.text" placeholder="屏幕展示文本 / 说明" />
      </div>

      <div v-else-if="node.type === 'skill'" class="node-body grid grid-2">
        <el-input v-model="node.code" placeholder="技能编码，如 service_hours" />
        <el-input v-model="node.argsText" placeholder='参数 JSON，可选' />
      </div>

      <div v-else-if="node.type === 'llm'" class="node-body">
        <el-input v-model="node.prompt" type="textarea" :rows="2" placeholder="让模型按当前角色人设生成回复，可引用触发输入" />
      </div>

      <div v-else-if="node.type === 'handoff'" class="node-body">
        <el-input v-model="node.reason" placeholder="转人工原因" />
      </div>

      <div v-else-if="node.type === 'alarm'" class="node-body grid grid-2">
        <el-select v-model="node.severity" style="width: 100%">
          <el-option label="一般" value="warning" /><el-option label="严重" value="error" /><el-option label="紧急" value="critical" />
        </el-select>
        <el-input v-model="node.message" placeholder="告警内容" />
      </div>

      <div v-else-if="node.type === 'memory'" class="node-body">
        <div class="grid grid-2">
          <el-input v-model="node.personKey" placeholder="当事人标识（可选）" />
          <el-switch v-model="node.consented" active-text="已获授权" />
        </div>
        <el-input v-model="node.text" type="textarea" :rows="2" placeholder="写入的记忆内容" style="margin-top: 8px" />
      </div>

      <div v-else-if="node.type === 'end'" class="node-body">
        <span class="muted">结束当前编排</span>
      </div>
    </div>

    <el-button class="add-node" size="small" @click="addNode">+ 添加节点</el-button>
  </div>
</template>

<script setup>
import { computed } from 'vue';

defineOptions({ name: 'FlowEditor' });
const props = defineProps({
  nodes: { type: Array, default: () => [] },
  depth: { type: Number, default: 0 },
  actions: { type: Array, default: () => [] },
  expressions: { type: Array, default: () => [] },
  audios: { type: Array, default: () => [] },
});
const emit = defineEmits(['change']);

const nodeTypes = [
  { value: 'say', label: '播报' },
  { value: 'action', label: '动作' },
  { value: 'expression', label: '表情' },
  { value: 'audio', label: '音乐音频' },
  { value: 'condition', label: '条件分支' },
  { value: 'wait', label: '等待' },
  { value: 'llm', label: '模型生成' },
  { value: 'skill', label: '技能调用' },
  { value: 'screen', label: '屏幕/灯光' },
  { value: 'handoff', label: '转人工' },
  { value: 'alarm', label: '告警' },
  { value: 'memory', label: '记忆' },
  { value: 'end', label: '结束' },
];
const operators = [
  { value: 'eq', label: '等于' }, { value: 'ne', label: '不等于' },
  { value: 'gt', label: '大于' }, { value: 'gte', label: '大于等于' },
  { value: 'lt', label: '小于' }, { value: 'lte', label: '小于等于' },
  { value: 'contains', label: '包含' }, { value: 'not_contains', label: '不包含' },
  { value: 'exists', label: '存在' },
];

const actionGroups = computed(() => {
  const map = new Map();
  for (const a of props.actions || []) {
    const key = `${a.category || '未分类'} / ${a.groupName || '未分组'}`;
    if (!map.has(key)) map.set(key, { name: key, items: [] });
    map.get(key).items.push(a);
  }
  return [...map.values()];
});

const expressionGroups = computed(() => {
  const map = new Map();
  for (const e of props.expressions || []) {
    const key = e.category || '未分类';
    if (!map.has(key)) map.set(key, { name: key, items: [] });
    map.get(key).items.push(e);
  }
  return [...map.values()];
});

function uid() { return `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`; }

function defaults(type) {
  if (type === 'say') return { id: uid(), type, text: '' };
  if (type === 'action') return { id: uid(), type, actionId: '', actionType: 'builtin' };
  if (type === 'expression') return { id: uid(), type, expressionKey: '', name: '' };
  if (type === 'audio') return { id: uid(), type, audioId: null, fileName: '', title: '', volume: 0.7 };
  if (type === 'condition') return { id: uid(), type, field: 'input.text', op: 'contains', value: '', then: [], else: [] };
  if (type === 'wait') return { id: uid(), type, ms: 500 };
  if (type === 'screen') return { id: uid(), type, ui: 'notice', text: '' };
  if (type === 'skill') return { id: uid(), type, code: '', argsText: '{}' };
  if (type === 'llm') return { id: uid(), type, prompt: '' };
  if (type === 'handoff') return { id: uid(), type, reason: '' };
  if (type === 'alarm') return { id: uid(), type, severity: 'warning', message: '' };
  if (type === 'memory') return { id: uid(), type, personKey: '', consented: false, text: '' };
  return { id: uid(), type: 'end' };
}

function addNode() { props.nodes.push(defaults('say')); emit('change'); }
function addChild(node, key) { if (!Array.isArray(node[key])) node[key] = []; node[key].push(defaults('say')); emit('change'); }
function remove(node) { const i = props.nodes.indexOf(node); if (i >= 0) props.nodes.splice(i, 1); emit('change'); }
function move(node, delta) {
  const i = props.nodes.indexOf(node);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= props.nodes.length) return;
  const [item] = props.nodes.splice(i, 1);
  props.nodes.splice(j, 0, item);
  emit('change');
}
function changeType(node, type) {
  Object.keys(node).forEach((k) => { if (!['id', 'type'].includes(k)) delete node[k]; });
  Object.assign(node, defaults(type), { id: node.id, type });
  emit('change');
}
function pickAction(node, value) {
  const a = props.actions.find((x) => (x.sourceType === 'robot_builtin' ? x.actionId : x.name) === value);
  node.actionId = value;
  node.actionType = a && a.sourceType !== 'robot_builtin' ? 'ubx' : 'builtin';
  node.actionName = a ? a.name : '';
  emit('change');
}

function pickExpression(node, value) {
  const e = props.expressions.find((x) => x.expressionKey === value);
  node.expressionKey = value;
  node.name = e ? e.name : '';
  emit('change');
}

function pickAudio(node, value) {
  const a = props.audios.find((x) => x.id === value);
  node.audioId = value;
  node.fileName = a ? a.fileName : '';
  node.title = a ? a.title : '';
  emit('change');
}
</script>

<style scoped>
.flow-list.nested { margin-left: 14px; border-left: 2px solid #e6ebe7; padding-left: 12px; }
.flow-node { border: 1px solid #e4e9e5; border-radius: 10px; padding: 10px; margin-bottom: 10px; background: #fff; }
.flow-node.t-condition { background: #fbfaf5; border-color: #e7e0c9; }
.flow-node.t-alarm { border-color: #efd3cf; }
.node-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.node-index { font-size: 12px; color: #8a938e; }
.node-body { display: flex; flex-direction: column; gap: 6px; }
.branches { margin-top: 10px; display: grid; gap: 10px; }
.branch { border: 1px dashed #e4e9e5; border-radius: 8px; padding: 8px; }
.branch-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; font-size: 12px; }
.add-node { width: 100%; border-style: dashed; }
</style>
