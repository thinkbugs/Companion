<template>
  <div>
    <div class="page-head">
      <div>
        <h2>用户与记忆</h2>
        <p>身份/情节记忆与授权状态；撤回与“遗忘此人”都会写入审计</p>
      </div>
      <div class="spacer"></div>
      <template v-if="tab === 'memory'">
        <el-select v-model="deviceId" clearable placeholder="全部设备" style="width: 200px" @change="load">
          <el-option v-for="d in devices" :key="d.id" :label="d.name" :value="d.id" />
        </el-select>
        <el-select v-model="person" clearable filterable allow-create placeholder="当事人" style="width: 170px" @change="load">
          <el-option v-for="p in persons" :key="p" :label="p" :value="p" />
        </el-select>
        <el-button @click="load">筛选</el-button>
        <el-button v-if="auth.can('memories:write')" type="primary" @click="openAdd">新增记忆</el-button>
      </template>
    </div>

    <el-tabs v-model="tab">
      <el-tab-pane label="人物记忆" name="people">
        <div class="toolbar">
          <el-input v-model="peopleQ" placeholder="搜索姓名 / 关系 / ID" clearable style="width: 260px" @keyup.enter="loadPeople" />
          <el-button @click="loadPeople">筛选</el-button>
          <el-button @click="loadPeople">刷新</el-button>
          <div class="spacer"></div>
          <span class="muted" style="font-size: 12px">人物记忆开关关闭后，实时上下文不再注入该人物记忆</span>
        </div>
        <div class="card">
          <el-table :data="people" size="default" empty-text="暂无人物">
            <el-table-column label="人物" min-width="180">
              <template #default="{ row }">
                <b>{{ row.name }}</b>
                <div class="muted" style="font-size: 12px">{{ row.relation || '未标注关系' }}<span v-if="row.sn"> · {{ row.sn }}</span></div>
              </template>
            </el-table-column>
            <el-table-column prop="deviceName" label="绑定设备" width="150" />
            <el-table-column label="记忆" width="90">
              <template #default="{ row }">{{ row.memoryCount }} 条</template>
            </el-table-column>
            <el-table-column label="记忆开关" width="120">
              <template #default="{ row }">
                <el-switch v-model="row.memoryEnabled" :loading="row._saving" @change="(v) => setPersonMemory(row, v)" />
              </template>
            </el-table-column>
            <el-table-column label="最近出现" width="130">
              <template #default="{ row }">{{ fmt(row.lastSeenAt) }}</template>
            </el-table-column>
            <el-table-column label="操作" width="150">
              <template #default="{ row }">
                <el-button size="small" @click="openPerson(row)">详情</el-button>
                <el-button size="small" @click="openPerson(row)">记忆</el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>

        <el-dialog v-model="personDetailVisible" :title="personDetail ? `${personDetail.name} · 人物记忆` : '人物详情'" width="720px">
          <template v-if="personDetail">
            <div style="display: flex; gap: 14px; align-items: center; flex-wrap: wrap; margin-bottom: 12px">
              <span>关系：{{ personDetail.relation || '未标注' }}</span>
              <span>设备：{{ personDetail.deviceName || '-' }}</span>
              <span>开关：<el-switch v-model="personDetail.memoryEnabled" @change="(v) => setPersonMemory(personDetail, v)" /></span>
            </div>
            <div style="display: flex; gap: 8px; align-items: center; margin-bottom: 10px">
              <el-input v-model="newPersonMemory.content" placeholder="新增一条真实记忆，例如：喜欢喝茶" style="flex: 1" />
              <el-select v-model="newPersonMemory.type" style="width: 100px">
                <el-option label="偏好" value="pref" />
                <el-option label="事实" value="fact" />
                <el-option label="事件" value="event" />
              </el-select>
              <el-button type="primary" :loading="addingPersonMemory" @click="addPersonMemory">新增</el-button>
            </div>
            <el-table :data="personMemories" size="small" empty-text="暂无记忆">
              <el-table-column prop="content" label="内容" min-width="300" />
              <el-table-column label="类型" width="80">
                <template #default="{ row }">{{ row.type === 'pref' ? '偏好' : row.type === 'event' ? '事件' : '事实' }}</template>
              </el-table-column>
              <el-table-column label="置信度" width="90">
                <template #default="{ row }">{{ Math.round((row.confidence || 0) * 100) }}%</template>
              </el-table-column>
              <el-table-column label="时间" width="120">
                <template #default="{ row }">{{ fmt(row.updatedAt) }}</template>
              </el-table-column>
              <el-table-column label="操作" width="90">
                <template #default="{ row }">
                  <el-button size="small" type="danger" plain @click="removePersonMemory(row)">删除</el-button>
                </template>
              </el-table-column>
            </el-table>
            <p class="muted" style="font-size: 12px; margin-top: 8px">删除为软删除，实时上下文会立即排除；导出可走 /openapi/v1/people/:id/memory/export</p>
          </template>
        </el-dialog>
      </el-tab-pane>

      <el-tab-pane label="记忆" name="memory">
        <el-alert
          type="info" :closable="false" show-icon style="margin-bottom: 14px"
          title="隐私边界"
          description="默认不向设备注入任何记忆；只有明确选择当事人（或人脸识别绑定后）才注入该当事人的已授权记忆。撤回与遗忘不可恢复，请谨慎操作。"
        />

        <div class="card">
          <el-table :data="memories" size="default" empty-text="暂无记忆">
            <el-table-column label="设备" width="170">
              <template #default="{ row }">{{ row.device_name }}</template>
            </el-table-column>
            <el-table-column prop="person_key" label="当事人" width="140" />
            <el-table-column label="类型" width="90">
              <template #default="{ row }">{{ row.kind === 'identity' ? '身份' : '情节' }}</template>
            </el-table-column>
            <el-table-column prop="text" label="内容" min-width="320" show-overflow-tooltip />
            <el-table-column label="授权" width="90">
              <template #default="{ row }"><el-tag size="small" :type="row.consented ? 'success' : 'info'">{{ row.consented ? '已授权' : '未标注' }}</el-tag></template>
            </el-table-column>
            <el-table-column label="来源" width="90">
              <template #default="{ row }">{{ row.source === 'admin' ? '后台录入' : row.source === 'aicontrol' ? 'AIControl' : '模型提取' }}</template>
            </el-table-column>
            <el-table-column label="时间" width="130">
              <template #default="{ row }">{{ fmt(row.created_at) }}</template>
            </el-table-column>
            <el-table-column label="操作" width="170">
              <template #default="{ row }">
                <el-button v-if="auth.can('memories:write')" size="small" type="danger" plain @click="revoke(row)">撤回</el-button>
                <el-button v-if="auth.can('memories:write')" size="small" @click="forget(row)">遗忘此人</el-button>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane label="人脸身份" name="faces">
        <el-alert
          type="info" :closable="false" show-icon style="margin-bottom: 14px"
          title="身份映射"
          description="把机器人已注册的人脸名称/ID 映射到当事人标识；识别成功后才会注入该当事人的授权记忆。SDK 未提供人脸注册写入接口，注册需端侧完成。"
        />
        <div class="toolbar">
          <el-button @click="loadFaces">刷新</el-button>
          <el-button :disabled="!devices.length" @click="recognise">识别测试</el-button>
          <div class="spacer"></div>
          <el-button v-if="auth.can('faces:write')" type="primary" @click="openFace()">新增人脸档案</el-button>
        </div>
        <div class="card">
          <el-table :data="faces" size="default" empty-text="暂无人脸档案">
            <el-table-column prop="personKey" label="当事人标识" width="150" />
            <el-table-column prop="displayName" label="显示名" width="150" />
            <el-table-column prop="robotFaceName" label="机器人人脸名称/ID" min-width="200" />
            <el-table-column label="授权" width="90">
              <template #default="{ row }"><el-tag size="small" :type="row.consented ? 'success' : 'info'">{{ row.consented ? '已授权' : '未标注' }}</el-tag></template>
            </el-table-column>
            <el-table-column label="状态" width="90">
              <template #default="{ row }"><el-tag size="small" :type="row.status === 'active' ? 'success' : 'info'">{{ row.status === 'active' ? '启用' : '停用' }}</el-tag></template>
            </el-table-column>
            <el-table-column prop="notes" label="备注" min-width="160" show-overflow-tooltip />
            <el-table-column v-if="auth.can('faces:write')" label="操作" width="160">
              <template #default="{ row }">
                <el-button size="small" @click="openFace(row)">编辑</el-button>
                <el-popconfirm title="确认删除该人脸档案？" @confirm="removeFace(row)">
                  <template #reference><el-button size="small" type="danger" plain>删除</el-button></template>
                </el-popconfirm>
              </template>
            </el-table-column>
          </el-table>
        </div>
        <pre v-if="faceResult" class="mono" style="white-space: pre-wrap; background: #f7f6f1; padding: 12px; border-radius: 8px; margin-top: 14px; max-height: 260px; overflow: auto">{{ JSON.stringify(faceResult, null, 2) }}</pre>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="faceVisible" :title="faceForm.id ? '编辑人脸档案' : '新增人脸档案'" width="500px">
      <el-form label-position="top">
        <el-form-item label="当事人标识"><el-input v-model="faceForm.personKey" :disabled="!!faceForm.id" placeholder="例如：张老兵" /></el-form-item>
        <el-form-item label="显示名"><el-input v-model="faceForm.displayName" /></el-form-item>
        <el-form-item label="机器人人脸名称/ID"><el-input v-model="faceForm.robotFaceName" placeholder="与人脸识别返回的 name 或 id 一致" /></el-form-item>
        <el-form-item label="授权"><el-switch v-model="faceForm.consented" /></el-form-item>
        <el-form-item label="状态">
          <el-radio-group v-model="faceForm.status">
            <el-radio-button value="active">启用</el-radio-button>
            <el-radio-button value="disabled">停用</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="备注"><el-input v-model="faceForm.notes" type="textarea" :rows="2" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="faceVisible = false">取消</el-button>
        <el-button type="primary" :loading="faceSaving" @click="saveFace">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="addVisible" title="新增记忆" width="480px">
      <el-form label-position="top">
        <el-form-item label="设备">
          <el-select v-model="form.deviceId" style="width: 100%">
            <el-option v-for="d in devices" :key="d.id" :label="d.name" :value="d.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="当事人标识"><el-input v-model="form.personKey" placeholder="例如：张老兵" /></el-form-item>
        <el-form-item label="类型">
          <el-radio-group v-model="form.kind">
            <el-radio-button value="episodic">情节记忆</el-radio-button>
            <el-radio-button value="identity">身份记忆</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="内容"><el-input v-model="form.text" type="textarea" :rows="3" placeholder="例如：喜欢听红歌，尤其是《我是一个兵》" /></el-form-item>
        <el-checkbox v-model="form.consented">本人已明确授权记录该信息</el-checkbox>
      </el-form>
      <template #footer>
        <el-button @click="addVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const tab = ref('people');
const devices = ref([]);
const memories = ref([]);
const people = ref([]);
const peopleQ = ref('');
const personDetailVisible = ref(false);
const personDetail = ref(null);
const personMemories = ref([]);
const addingPersonMemory = ref(false);
const newPersonMemory = reactive({ content: '', type: 'pref' });
const deviceId = ref(null);
const person = ref('');
const addVisible = ref(false);
const saving = ref(false);
const form = reactive({ deviceId: null, personKey: '', kind: 'episodic', text: '', consented: true });
const faces = ref([]);
const faceVisible = ref(false);
const faceSaving = ref(false);
const faceResult = ref(null);
const faceForm = reactive({ id: null, personKey: '', displayName: '', robotFaceName: '', consented: true, status: 'active', notes: '' });

const persons = computed(() => [...new Set(memories.value.map((m) => m.person_key))]);

function fmt(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

async function loadPeople() {
  try {
    const params = new URLSearchParams();
    if (peopleQ.value.trim()) params.set('q', peopleQ.value.trim());
    const data = await api(`/api/people?${params.toString()}`);
    people.value = (data.people || []).map((p) => ({ ...p, _saving: false }));
  } catch (e) {
    ElMessage.error(e.message);
  }
}

async function openPerson(row) {
  try {
    const data = await api(`/api/people/${encodeURIComponent(row.id)}`);
    personDetail.value = data.person;
    personMemories.value = data.memories || [];
    newPersonMemory.content = '';
    personDetailVisible.value = true;
  } catch (e) {
    ElMessage.error(e.message);
  }
}

async function setPersonMemory(target, value) {
  if (!target) return;
  target._saving = true;
  try {
    const data = await api(`/api/people/${encodeURIComponent(target.id)}`, { method: 'PATCH', body: { memoryEnabled: !!value } });
    target.memoryEnabled = data.person.memoryEnabled;
    if (personDetail.value && personDetail.value.id === target.id) personDetail.value.memoryEnabled = data.person.memoryEnabled;
    const row = people.value.find((p) => p.id === target.id);
    if (row) row.memoryEnabled = data.person.memoryEnabled;
    ElMessage.success(data.person.memoryEnabled ? '已开启该人物记忆' : '已关闭该人物记忆');
  } catch (e) {
    target.memoryEnabled = !value;
    ElMessage.error(e.message);
  } finally {
    target._saving = false;
  }
}

async function addPersonMemory() {
  if (!personDetail.value) return;
  const content = newPersonMemory.content.trim();
  if (!content) { ElMessage.warning('请输入记忆内容'); return; }
  addingPersonMemory.value = true;
  try {
    const data = await api(`/api/people/${encodeURIComponent(personDetail.value.id)}/memory`, {
      method: 'POST',
      body: { content, type: newPersonMemory.type, confidence: 0.9 },
    });
    ElMessage.success(data.duplicate ? '已有相似记忆，未重复添加' : '记忆已添加');
    newPersonMemory.content = '';
    await openPerson(personDetail.value);
    await loadPeople();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    addingPersonMemory.value = false;
  }
}

async function removePersonMemory(memory) {
  if (!personDetail.value) return;
  try {
    await ElMessageBox.confirm('确认删除这条记忆？删除后实时对话将不再引用。', '删除记忆', { type: 'warning' });
    await api(`/api/people/${encodeURIComponent(personDetail.value.id)}/memory/${encodeURIComponent(memory.id)}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await openPerson(personDetail.value);
    await loadPeople();
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '删除失败');
  }
}

async function load() {
  const params = new URLSearchParams();
  if (deviceId.value) params.set('deviceId', deviceId.value);
  if (person.value) params.set('person', person.value);
  try {
    const data = await api(`/api/memories?${params.toString()}`);
    memories.value = data.memories || [];
  } catch (e) {
    ElMessage.error(e.message);
  }
}

function openAdd() {
  Object.assign(form, { deviceId: deviceId.value || devices.value[0]?.id || null, personKey: '', kind: 'episodic', text: '', consented: true });
  addVisible.value = true;
}

async function save() {
  if (!form.deviceId || !form.personKey.trim() || !form.text.trim()) { ElMessage.warning('设备、当事人与内容必填'); return; }
  saving.value = true;
  try {
    await api('/api/memories', { method: 'POST', body: { ...form, personKey: form.personKey.trim(), text: form.text.trim() } });
    ElMessage.success('已保存');
    addVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    saving.value = false;
  }
}

async function revoke(row) {
  try {
    await ElMessageBox.confirm('确认撤回该条记忆？撤回后不会再注入设备。', '撤回确认', { type: 'warning' });
    await api(`/api/memories/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已撤回');
    await load();
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '操作失败');
  }
}

async function forget(row) {
  try {
    await ElMessageBox.confirm(`确认遗忘「${row.person_key}」在「${row.device_name}」的全部记忆？该操作不可恢复。`, '隐私操作确认', { type: 'warning' });
    const r = await api('/api/memories/forget', { method: 'POST', body: { deviceId: row.device_id, personKey: row.person_key } });
    ElMessage.success(`已遗忘 ${r.revoked} 条`);
    await load();
  } catch (e) {
    if (e !== 'cancel') ElMessage.error(e.message || '操作失败');
  }
}

async function loadFaces() {
  try {
    const data = await api('/api/faces');
    faces.value = data.faces || [];
  } catch (e) {
    ElMessage.error(e.message);
  }
}

function openFace(row) {
  Object.assign(faceForm, {
    id: row?.id || null, personKey: row?.personKey || '', displayName: row?.displayName || '',
    robotFaceName: row?.robotFaceName || '', consented: row?.consented !== false,
    status: row?.status || 'active', notes: row?.notes || '',
  });
  faceVisible.value = true;
}

async function saveFace() {
  if (!faceForm.personKey.trim()) { ElMessage.warning('当事人标识必填'); return; }
  faceSaving.value = true;
  try {
    const body = { ...faceForm, personKey: faceForm.personKey.trim() };
    if (faceForm.id) await api(`/api/faces/${faceForm.id}`, { method: 'PATCH', body });
    else await api('/api/faces', { method: 'POST', body });
    ElMessage.success('已保存并同步数据面');
    faceVisible.value = false;
    await loadFaces();
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    faceSaving.value = false;
  }
}

async function removeFace(row) {
  try {
    await api(`/api/faces/${row.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await loadFaces();
  } catch (e) {
    ElMessage.error(e.message);
  }
}

async function recognise() {
  faceResult.value = null;
  try {
    faceResult.value = await api('/api/faces/recognise', { method: 'POST', body: { deviceId: devices.value[0]?.id } });
  } catch (e) {
    faceResult.value = { error: e.message, data: e.data };
  }
}

onMounted(async () => {
  try {
    const d = await api('/api/devices');
    devices.value = d.devices || [];
  } catch { /* ignore */ }
  load();
  loadPeople();
  loadFaces();
});
</script>
