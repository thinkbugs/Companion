<template>
  <div>
    <div class="page-head">
      <div>
        <h2>媒体库</h2>
        <p>表情、场景音频与歌曲音乐分域编目：预览、分组、试播，并可直接用于编排与节目</p>
      </div>
      <div class="spacer"></div>
      <el-button @click="load">刷新</el-button>
      <template v-if="tab === 'expressions' && auth.can('media:write')">
        <el-button @click="importExpressions">恢复内置表情</el-button>
        <el-button @click="syncCompanionExpressions">同步 Companion 表情库</el-button>
        <el-button type="primary" @click="openExpressionUpload">上传表情</el-button>
      </template>
      <el-button v-if="tab === 'audio' && auth.can('media:write')" type="primary" @click="openAudioUpload">上传音频</el-button>
      <el-button v-if="tab === 'music' && auth.can('media:write')" type="primary" @click="openMusicUpload">上传音乐</el-button>
    </div>

    <div class="grid grid-4">
      <div class="card stat accent"><div class="stat-label">表情</div><div class="stat-value">{{ expressions.length }}</div><div class="stat-hint">{{ builtinExpressionCount }} 个机器人内置 · {{ expressionCategories }} 类</div></div>
      <div class="card stat"><div class="stat-label">音频</div><div class="stat-value">{{ audios.length }}</div><div class="stat-hint">{{ audioCategories }} 个分类 · {{ formatBytes(audioBytes) }}</div></div>
      <div class="card stat"><div class="stat-label">音乐</div><div class="stat-value">{{ musicTracks.length }}</div><div class="stat-hint">{{ musicTrackCountLabel }}</div></div>
      <div class="card stat"><div class="stat-label">媒体存储</div><div class="stat-value">{{ formatBytes(totalBytes) }}</div><div class="stat-hint">表情 {{ formatBytes(expressionBytes) }} · 音频 {{ formatBytes(audioBytes) }} · 音乐 {{ formatBytes(musicBytes) }}</div></div>
    </div>

    <el-tabs v-model="tab" style="margin-top: 14px">
      <el-tab-pane label="表情包" name="expressions">
        <div class="card card-pad" style="display: flex; gap: 10px; align-items: center; flex-wrap: wrap">
          <el-input v-model="expressionSearch" placeholder="搜索表情名 / key / 标签" clearable style="width: 280px" />
          <el-select v-model="expressionCategory" clearable placeholder="全部类别" style="width: 160px">
            <el-option v-for="c in expressionCategoryOptions" :key="c" :label="c" :value="c" />
          </el-select>
          <el-select v-model="testDeviceId" style="width: 240px" placeholder="试播设备（Mini）">
            <el-option v-for="d in miniDevices" :key="d.id" :label="d.name" :value="d.id" />
          </el-select>
          <span class="muted" style="font-size: 12px">{{ filteredExpressions.length }} 个表情</span>
        </div>
        <div class="expression-grid">
          <div v-for="e in pagedExpressions" :key="e.id" class="card expression-card">
            <div class="expression-preview">
              <img v-if="e.assetType === 'custom' && e.mime !== 'application/json'" :src="e.assetUrl" :alt="e.name" />
              <div v-else-if="e.mime === 'application/json'" class="lottie-tile">Lottie</div>
              <FacePreview v-else :mood="e.mood" />
              <span class="kind">{{ e.assetType === 'robot_builtin' ? '内置' : '自定义' }}</span>
            </div>
            <div class="expression-body">
              <div class="expression-title"><b>{{ e.name }}</b><el-tag size="small" effect="plain">{{ e.category }}</el-tag></div>
              <div class="mono muted" style="font-size: 12px">{{ e.expressionKey || e.code }}<span v-if="e.durationMs"> · {{ (e.durationMs / 1000).toFixed(1) }}s</span></div>
              <div class="tag-line" style="margin-top: 6px"><el-tag v-for="t in e.tags.slice(0, 4)" :key="t" size="small" effect="plain">{{ t }}</el-tag></div>
              <div class="expression-actions">
                <el-button size="small" :disabled="!e.expressionKey || e.status !== 'published'" @click="testExpression(e)">试播</el-button>
                <el-button v-if="auth.can('media:write')" size="small" @click="editExpression(e)">编辑</el-button>
                <el-popconfirm v-if="auth.can('media:write') && e.assetType !== 'robot_builtin'" title="确认删除该自定义表情？" @confirm="removeExpression(e)">
                  <template #reference><el-button size="small" type="danger" plain>删除</el-button></template>
                </el-popconfirm>
              </div>
            </div>
          </div>
        </div>
        <div style="display:flex;justify-content:center;margin-top:16px">
          <el-pagination v-model:current-page="expressionPage" :page-size="expressionPageSize" :total="filteredExpressions.length" layout="prev, pager, next, total" />
        </div>
      </el-tab-pane>

      <el-tab-pane label="音频" name="audio">
        <div class="card card-pad" style="display: flex; gap: 10px; align-items: center; flex-wrap: wrap">
          <el-input v-model="audioSearch" placeholder="搜索标题 / 分类 / 标签" clearable style="width: 280px" />
          <el-select v-model="audioCategory" clearable placeholder="全部类别" style="width: 160px">
            <el-option v-for="c in audioCategoryOptions" :key="c" :label="c" :value="c" />
          </el-select>
          <el-select v-model="testDeviceId" style="width: 240px" placeholder="试播设备（Companion）" @change="refreshRobotLibrary">
            <el-option v-for="d in miniDevices" :key="d.id" :label="d.name" :value="d.id" />
          </el-select>
          <span class="muted" style="font-size: 12px">{{ filteredAudios.length }} 个音频 · 机器人音乐库 {{ robotNames.length }} 首</span>
        </div>
        <div class="card">
          <el-table :data="filteredAudios" size="default" empty-text="暂无音频">
            <el-table-column label="音频" min-width="220">
              <template #default="{ row }">
                <b>{{ row.title }}</b>
                <div class="muted" style="font-size: 12px">{{ row.category }} · {{ row.source || '未标注来源' }}</div>
              </template>
            </el-table-column>
            <el-table-column label="试听" min-width="260">
              <template #default="{ row }"><audio :src="row.audioUrl" controls preload="metadata" style="width: 100%; height: 32px" /></template>
            </el-table-column>
            <el-table-column label="时长 / 大小" width="120">
              <template #default="{ row }"><div>{{ row.durationMs ? (row.durationMs / 1000).toFixed(1) + 's' : '-' }}</div><div class="muted" style="font-size: 12px">{{ formatBytes(row.bytes) }}</div></template>
            </el-table-column>
            <el-table-column label="标签" min-width="150">
              <template #default="{ row }"><el-tag v-for="t in row.tags.slice(0, 3)" :key="t" size="small" effect="plain" style="margin-right: 4px">{{ t }}</el-tag></template>
            </el-table-column>
            <el-table-column label="机器人" width="100">
              <template #default="{ row }">
                <el-tag :type="isRobotReady(row.robotFileName || row.fileName) ? 'success' : 'info'" size="small" effect="plain">
                  {{ isRobotReady(row.robotFileName || row.fileName) ? '可播' : '未同步' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="license" label="授权" width="120" show-overflow-tooltip />
            <el-table-column label="操作" width="190" fixed="right">
              <template #default="{ row }">
                <el-button size="small" @click="testAudio(row)">试播</el-button>
                <el-button v-if="auth.can('media:write')" size="small" @click="editAudio(row)">编辑</el-button>
                <el-popconfirm v-if="auth.can('media:write')" title="确认删除该音频？" @confirm="removeAudio(row)">
                  <template #reference><el-button size="small" type="danger" plain>删除</el-button></template>
                </el-popconfirm>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </el-tab-pane>

      <el-tab-pane label="音乐" name="music">
        <div class="card card-pad" style="display: flex; gap: 10px; align-items: center; flex-wrap: wrap">
          <el-input v-model="musicSearch" placeholder="搜索歌曲 / 歌手 / 专辑 / 标签" clearable style="width: 300px" />
          <el-select v-model="musicCategory" clearable placeholder="全部曲风" style="width: 160px">
            <el-option v-for="c in musicCategoryOptions" :key="c" :label="c" :value="c" />
          </el-select>
          <el-select v-model="testDeviceId" style="width: 240px" placeholder="试播设备（Companion）" @change="refreshRobotLibrary">
            <el-option v-for="d in miniDevices" :key="d.id" :label="d.name" :value="d.id" />
          </el-select>
          <span class="muted" style="font-size: 12px">{{ filteredMusic.length }} 首歌曲 · 机器人音乐库 {{ robotNames.length }} 首</span>
        </div>
        <div class="card card-pad" style="margin-bottom: 10px; display: flex; gap: 10px; align-items: center; flex-wrap: wrap">
          <el-tag :type="musicIndexState.ok === true ? 'success' : (musicIndexState.ok === false ? 'danger' : 'info')" size="small" effect="plain">
            {{ musicIndexState.ok === true ? '歌名索引已同步' : (musicIndexState.ok === false ? '歌名索引未同步' : '歌名索引待同步') }}
          </el-tag>
          <span class="muted" style="font-size: 12px">{{ musicIndexHint }}</span>
          <el-button v-if="auth.can('media:write') && musicIndexState.ok === false" size="small" :loading="indexSyncing" @click="retryMusicIndex">立即重试</el-button>
        </div>
        <div class="card">
          <el-table :data="filteredMusic" size="default" empty-text="暂无歌曲，上传后可同步到机器人音乐库">
            <el-table-column label="歌曲" min-width="230">
              <template #default="{ row }">
                <b>{{ row.title }}</b>
                <div class="muted" style="font-size: 12px">{{ row.artist || '未知歌手' }}<span v-if="row.album"> · {{ row.album }}</span></div>
              </template>
            </el-table-column>
            <el-table-column label="试听" min-width="230">
              <template #default="{ row }"><audio :src="row.fileUrl" controls preload="metadata" style="width: 100%; height: 32px" /></template>
            </el-table-column>
            <el-table-column prop="category" label="曲风" width="110" />
            <el-table-column label="时长 / 大小" width="120">
              <template #default="{ row }"><div>{{ row.durationMs ? (row.durationMs / 1000).toFixed(1) + 's' : '-' }}</div><div class="muted" style="font-size: 12px">{{ formatBytes(row.bytes) }}</div></template>
            </el-table-column>
            <el-table-column label="标签" min-width="150">
              <template #default="{ row }"><el-tag v-for="t in row.tags.slice(0, 3)" :key="t" size="small" effect="plain" style="margin-right: 4px">{{ t }}</el-tag></template>
            </el-table-column>
            <el-table-column label="机器人" width="100">
              <template #default="{ row }">
                <el-tag :type="isRobotReady(row.robotFileName || row.fileName) ? 'success' : 'info'" size="small" effect="plain">
                  {{ isRobotReady(row.robotFileName || row.fileName) ? '可播' : '未同步' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="操作" width="250" fixed="right">
              <template #default="{ row }">
                <el-button size="small" @click="testMusic(row)">试播</el-button>
                <el-button v-if="auth.can('media:write')" size="small" :loading="syncingId === row.id" @click="syncMusic(row)">同步</el-button>
                <el-button v-if="auth.can('media:write')" size="small" @click="editMusic(row)">编辑</el-button>
                <el-popconfirm v-if="auth.can('media:write')" title="确认删除该歌曲？" @confirm="removeMusic(row)">
                  <template #reference><el-button size="small" type="danger" plain>删除</el-button></template>
                </el-popconfirm>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </el-tab-pane>
    </el-tabs>

    <el-dialog v-model="expressionUploadVisible" title="上传表情" width="600px">
      <input ref="expressionFileInput" type="file" accept=".png,.jpg,.jpeg,.gif,.webp,.json" style="display: none" @change="onExpressionFile" />
      <el-form label-position="top">
        <el-form-item label="文件">
          <el-button @click="expressionFileInput.click()">选择文件</el-button>
          <span class="muted" style="margin-left: 8px; font-size: 12px">{{ expressionFile?.name || '未选择' }}</span>
        </el-form-item>
        <div class="grid grid-2">
          <el-form-item label="显示名"><el-input v-model="expressionForm.name" /></el-form-item>
          <el-form-item label="机器人表情 Key（可选）"><el-input v-model="expressionForm.expressionKey" placeholder="如 codemao13" /></el-form-item>
          <el-form-item label="类别"><el-input v-model="expressionForm.category" placeholder="如 情绪表达" /></el-form-item>
          <el-form-item label="示意情绪">
            <el-select v-model="expressionForm.mood" style="width: 100%">
              <el-option v-for="m in moods" :key="m.value" :label="m.label" :value="m.value" />
            </el-select>
          </el-form-item>
        </div>
        <el-form-item label="标签（逗号分隔）"><el-input v-model="expressionForm.tags" /></el-form-item>
        <el-form-item label="说明"><el-input v-model="expressionForm.description" type="textarea" :rows="2" /></el-form-item>
      </el-form>
      <template #footer><el-button @click="expressionUploadVisible = false">取消</el-button><el-button type="primary" :loading="uploading" :disabled="!expressionFile" @click="uploadExpression">上传</el-button></template>
    </el-dialog>

    <el-dialog v-model="audioUploadVisible" title="上传音频" width="600px">
      <input ref="audioFileInput" type="file" accept=".mp3,.wav,.ogg,.m4a" style="display: none" @change="onAudioFile" />
      <el-form label-position="top">
        <el-form-item label="文件">
          <el-button @click="audioFileInput.click()">选择音频</el-button>
          <span class="muted" style="margin-left: 8px; font-size: 12px">{{ audioFile?.name || '未选择（≤20MB）' }}</span>
        </el-form-item>
        <div class="grid grid-2">
          <el-form-item label="标题"><el-input v-model="audioForm.title" /></el-form-item>
          <el-form-item label="类别"><el-input v-model="audioForm.category" placeholder="如 氛围音乐、提示音、环境音" /></el-form-item>
          <el-form-item label="来源"><el-input v-model="audioForm.source" placeholder="机器人内置 / 自录 / 授权曲库" /></el-form-item>
          <el-form-item label="授权说明"><el-input v-model="audioForm.license" placeholder="如 已购商用授权 / 公共版权" /></el-form-item>
        </div>
        <el-form-item label="标签（逗号分隔）"><el-input v-model="audioForm.tags" /></el-form-item>
      </el-form>
      <template #footer><el-button @click="audioUploadVisible = false">取消</el-button><el-button type="primary" :loading="uploading" :disabled="!audioFile" @click="uploadAudio">上传</el-button></template>
    </el-dialog>

    <el-dialog v-model="expressionEditVisible" title="编辑表情" width="560px">
      <el-form label-position="top">
        <div class="grid grid-2">
          <el-form-item label="显示名"><el-input v-model="expressionEdit.name" /></el-form-item>
          <el-form-item label="表情 Key"><el-input v-model="expressionEdit.expressionKey" /></el-form-item>
          <el-form-item label="类别"><el-input v-model="expressionEdit.category" /></el-form-item>
          <el-form-item label="示意情绪"><el-select v-model="expressionEdit.mood" style="width: 100%"><el-option v-for="m in moods" :key="m.value" :label="m.label" :value="m.value" /></el-select></el-form-item>
        </div>
        <el-form-item label="标签"><el-select v-model="expressionEdit.tags" multiple filterable allow-create default-first-option style="width: 100%" /></el-form-item>
        <el-form-item label="说明"><el-input v-model="expressionEdit.description" type="textarea" :rows="2" /></el-form-item>
        <el-form-item label="状态"><el-radio-group v-model="expressionEdit.status"><el-radio-button value="published">发布</el-radio-button><el-radio-button value="draft">草稿</el-radio-button></el-radio-group></el-form-item>
      </el-form>
      <template #footer><el-button @click="expressionEditVisible = false">取消</el-button><el-button type="primary" @click="saveExpressionEdit">保存</el-button></template>
    </el-dialog>

    <el-dialog v-model="audioEditVisible" title="编辑音频" width="560px">
      <el-form label-position="top">
        <div class="grid grid-2">
          <el-form-item label="标题"><el-input v-model="audioEdit.title" /></el-form-item>
          <el-form-item label="类别"><el-input v-model="audioEdit.category" /></el-form-item>
          <el-form-item label="来源"><el-input v-model="audioEdit.source" /></el-form-item>
          <el-form-item label="授权"><el-input v-model="audioEdit.license" /></el-form-item>
        </div>
        <el-form-item label="标签"><el-select v-model="audioEdit.tags" multiple filterable allow-create default-first-option style="width: 100%" /></el-form-item>
        <el-form-item label="状态"><el-radio-group v-model="audioEdit.status"><el-radio-button value="published">发布</el-radio-button><el-radio-button value="draft">草稿</el-radio-button></el-radio-group></el-form-item>
      </el-form>
      <template #footer><el-button @click="audioEditVisible = false">取消</el-button><el-button type="primary" @click="saveAudioEdit">保存</el-button></template>
    </el-dialog>

    <el-dialog v-model="musicUploadVisible" title="上传音乐" width="680px">
      <input ref="musicFileInput" type="file" accept=".mp3,.wav,.ogg,.m4a" style="display: none" @change="onMusicFile" />
      <el-form label-position="top">
        <el-form-item label="文件">
          <el-button @click="musicFileInput.click()">选择歌曲</el-button>
          <span class="muted" style="margin-left: 8px; font-size: 12px">{{ musicFile?.name || '未选择（≤40MB）' }}</span>
        </el-form-item>
        <div class="grid grid-3">
          <el-form-item label="歌名"><el-input v-model="musicForm.title" /></el-form-item>
          <el-form-item label="歌手"><el-input v-model="musicForm.artist" /></el-form-item>
          <el-form-item label="专辑"><el-input v-model="musicForm.album" /></el-form-item>
        </div>
        <div class="grid grid-3">
          <el-form-item label="曲风">
            <el-select v-model="musicForm.category" filterable allow-create default-first-option style="width: 100%">
              <el-option v-for="c in musicCategoryOptions" :key="c" :label="c" :value="c" />
            </el-select>
          </el-form-item>
          <el-form-item label="语言"><el-input v-model="musicForm.language" placeholder="国语 / 粤语 / 纯音乐" /></el-form-item>
          <el-form-item label="情绪"><el-input v-model="musicForm.mood" placeholder="温暖 / 激昂 / 怀旧" /></el-form-item>
        </div>
        <div class="grid grid-3">
          <el-form-item label="BPM"><el-input-number v-model="musicForm.bpm" :min="0" :max="300" style="width: 100%" /></el-form-item>
          <el-form-item label="来源"><el-input v-model="musicForm.source" placeholder="机器人内置 / 自录 / 授权曲库" /></el-form-item>
          <el-form-item label="授权说明"><el-input v-model="musicForm.license" placeholder="如 已购商用授权 / 公共版权" /></el-form-item>
        </div>
        <el-form-item label="标签（逗号分隔）"><el-input v-model="musicForm.tags" /></el-form-item>
        <el-form-item label="歌词 / LRC（可选）"><el-input v-model="musicForm.lyrics" type="textarea" :rows="3" class="mono" /></el-form-item>
      </el-form>
      <template #footer><el-button @click="musicUploadVisible = false">取消</el-button><el-button type="primary" :loading="uploading" :disabled="!musicFile" @click="uploadMusic">上传</el-button></template>
    </el-dialog>

    <el-dialog v-model="musicEditVisible" title="编辑音乐" width="640px">
      <el-form label-position="top">
        <div class="grid grid-3">
          <el-form-item label="歌名"><el-input v-model="musicEdit.title" /></el-form-item>
          <el-form-item label="歌手"><el-input v-model="musicEdit.artist" /></el-form-item>
          <el-form-item label="专辑"><el-input v-model="musicEdit.album" /></el-form-item>
        </div>
        <div class="grid grid-3">
          <el-form-item label="曲风">
            <el-select v-model="musicEdit.category" filterable allow-create default-first-option style="width: 100%">
              <el-option v-for="c in musicCategoryOptions" :key="c" :label="c" :value="c" />
            </el-select>
          </el-form-item>
          <el-form-item label="语言"><el-input v-model="musicEdit.language" /></el-form-item>
          <el-form-item label="情绪"><el-input v-model="musicEdit.mood" /></el-form-item>
        </div>
        <div class="grid grid-3">
          <el-form-item label="BPM"><el-input-number v-model="musicEdit.bpm" :min="0" :max="300" style="width: 100%" /></el-form-item>
          <el-form-item label="来源"><el-input v-model="musicEdit.source" /></el-form-item>
          <el-form-item label="授权"><el-input v-model="musicEdit.license" /></el-form-item>
        </div>
        <el-form-item label="标签"><el-select v-model="musicEdit.tags" multiple filterable allow-create default-first-option style="width: 100%" /></el-form-item>
        <el-form-item label="歌词 / LRC"><el-input v-model="musicEdit.lyrics" type="textarea" :rows="3" class="mono" /></el-form-item>
        <el-form-item label="状态"><el-radio-group v-model="musicEdit.status"><el-radio-button value="published">发布</el-radio-button><el-radio-button value="draft">草稿</el-radio-button></el-radio-group></el-form-item>
      </el-form>
      <template #footer><el-button @click="musicEditVisible = false">取消</el-button><el-button type="primary" @click="saveMusicEdit">保存</el-button></template>
    </el-dialog>

    <el-dialog v-model="resultVisible" title="试播结果" width="520px">
      <el-alert v-if="result" :type="result.ok ? 'success' : 'error'" :closable="false" show-icon :title="result.ok ? '已下发到机器人' : (result.error || '试播失败')" />
      <p v-if="result" class="muted" style="font-size: 12px; margin-top: 10px">{{ result.detail }}</p>
      <template #footer><el-button @click="resultVisible = false">关闭</el-button></template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { api } from '../api/client';
import { useAuth } from '../stores/auth';
import FacePreview from '../components/FacePreview.vue';

const auth = useAuth();
const tab = ref('expressions');
const expressions = ref([]);
const audios = ref([]);
const musicTracks = ref([]);
const mediaCategories = reactive({ audio: [], music: [] });
const robotNames = ref([]);
const musicIndexState = ref({});
const indexSyncing = ref(false);
const devices = ref([]);
const expressionSearch = ref('');
const expressionPage = ref(1);
const expressionPageSize = 24;
const expressionCategory = ref('');
const audioSearch = ref('');
const audioCategory = ref('');
const musicSearch = ref('');
const musicCategory = ref('');
const testDeviceId = ref(null);
const expressionUploadVisible = ref(false);
const audioUploadVisible = ref(false);
const musicUploadVisible = ref(false);
const expressionEditVisible = ref(false);
const audioEditVisible = ref(false);
const musicEditVisible = ref(false);
const resultVisible = ref(false);
const result = ref(null);
const uploading = ref(false);
const syncingId = ref(null);
const expressionFile = ref(null);
const audioFile = ref(null);
const musicFile = ref(null);
const expressionFileInput = ref(null);
const audioFileInput = ref(null);
const musicFileInput = ref(null);
const expressionForm = reactive({ name: '', expressionKey: '', category: '自定义表情', mood: 'neutral', tags: '', description: '' });
const audioForm = reactive({ title: '', category: '未分类', source: '', license: '', tags: '' });
const musicForm = reactive({ title: '', artist: '', album: '', category: '其他', language: '', mood: '', bpm: 0, source: '', license: '', tags: '', lyrics: '' });
const expressionEdit = reactive({ id: null, name: '', expressionKey: '', category: '', mood: 'neutral', tags: [], description: '', status: 'published' });
const audioEdit = reactive({ id: null, title: '', category: '', source: '', license: '', tags: [], status: 'published' });
const musicEdit = reactive({ id: null, title: '', artist: '', album: '', category: '', language: '', mood: '', bpm: 0, source: '', license: '', tags: [], lyrics: '', status: 'published' });
const moods = [
  { value: 'happy', label: '开心' }, { value: 'sad', label: '难过' }, { value: 'angry', label: '生气' },
  { value: 'surprised', label: '惊讶' }, { value: 'sleepy', label: '困倦' }, { value: 'shy', label: '害羞' },
  { value: 'playful', label: '调皮' }, { value: 'love', label: '喜爱' }, { value: 'cool', label: '酷' },
  { value: 'confused', label: '疑惑' }, { value: 'dizzy', label: '晕' }, { value: 'pain', label: '难受' },
  { value: 'neutral', label: '平静' },
];

const miniDevices = computed(() => devices.value.filter((d) => d.protocol !== 'aicontrol'));
const builtinExpressionCount = computed(() => expressions.value.filter((e) => e.assetType === 'robot_builtin').length);
const expressionCategories = computed(() => new Set(expressions.value.map((e) => e.category)).size);
const audioCategories = computed(() => new Set(audios.value.map((a) => a.category)).size);
const musicCategories = computed(() => new Set(musicTracks.value.map((m) => m.category)).size);
const musicTrackCountLabel = computed(() => `${musicCategories.value} 个曲风 · ${formatBytes(musicBytes.value)} · 机器人可播 ${musicTracks.value.filter((m) => isRobotReady(m.robotFileName || m.fileName)).length} 首`);
const musicIndexHint = computed(() => {
  const s = musicIndexState.value || {};
  if (s.ok === true) return `${s.count || 0} 首 · ${formatWhen(s.syncedAt)} 已提交机器人`;
  if (s.ok === false) return `${s.error || '提交失败'}${s.attemptedAt ? ` · ${formatWhen(s.attemptedAt)} 尝试` : ''}，后台会自动重试`;
  return '尚未提交，后台会自动同步';
});
const expressionCategoryOptions = computed(() => [...new Set(expressions.value.map((e) => e.category))]);
const audioCategoryOptions = computed(() => [...new Set([...(mediaCategories.audio || []), ...audios.value.map((a) => a.category)].filter(Boolean))]);
const musicCategoryOptions = computed(() => [...new Set([...(mediaCategories.music || []), ...musicTracks.value.map((m) => m.category)].filter(Boolean))]);
const expressionBytes = computed(() => expressions.value.reduce((n, e) => n + (e.bytes || 0), 0));
const audioBytes = computed(() => audios.value.reduce((n, a) => n + (a.bytes || 0), 0));
const musicBytes = computed(() => musicTracks.value.reduce((n, m) => n + (m.bytes || 0), 0));
const totalBytes = computed(() => expressionBytes.value + audioBytes.value + musicBytes.value);
const robotSet = computed(() => new Set(robotNames.value));
const pagedExpressions = computed(() => filteredExpressions.value.slice((expressionPage.value - 1) * expressionPageSize, expressionPage.value * expressionPageSize));
const filteredExpressions = computed(() => {
  const q = expressionSearch.value.trim().toLowerCase();
  return expressions.value.filter((e) => {
    if (expressionCategory.value && e.category !== expressionCategory.value) return false;
    if (!q) return true;
    return [e.name, e.code, e.expressionKey, e.category, e.description, ...(e.tags || [])].join(' ').toLowerCase().includes(q);
  });
});
const filteredAudios = computed(() => {
  const q = audioSearch.value.trim().toLowerCase();
  return audios.value.filter((a) => {
    if (audioCategory.value && a.category !== audioCategory.value) return false;
    if (!q) return true;
    return [a.title, a.category, a.source, a.license, ...(a.tags || [])].join(' ').toLowerCase().includes(q);
  });
});
const filteredMusic = computed(() => {
  const q = musicSearch.value.trim().toLowerCase();
  return musicTracks.value.filter((m) => {
    if (musicCategory.value && m.category !== musicCategory.value) return false;
    if (!q) return true;
    return [m.title, m.artist, m.album, m.category, m.language, m.mood, m.source, m.license, ...(m.tags || [])].join(' ').toLowerCase().includes(q);
  });
});

function robotName(fileName) {
  return String(fileName || '').replace(/\.[^.]+$/, '');
}

function isRobotReady(fileName) {
  return robotSet.value.has(robotName(fileName));
}

function formatBytes(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / 1024 / 1024).toFixed(1)} MB`;
}

function formatWhen(ts) {
  const n = Number(ts);
  if (!n) return '-';
  const d = new Date(n);
  const pad = (x) => String(x).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function load() {
  try {
    const [e, a, m, d, c] = await Promise.all([
      api('/api/expressions'), api('/api/audio-assets'), api('/api/music-tracks'),
      api('/api/devices'), api('/api/media/catalog/categories'),
    ]);
    expressions.value = e.expressions || [];
    audios.value = a.assets || [];
    musicTracks.value = m.tracks || [];
    musicIndexState.value = m.index || {};
    devices.value = d.devices || [];
    mediaCategories.audio = c.audio || [];
    mediaCategories.music = c.music || [];
    if (!testDeviceId.value && miniDevices.value.length) testDeviceId.value = miniDevices.value[0].id;
    await refreshRobotLibrary();
  } catch (err) { ElMessage.error(err.message); }
}

async function refreshRobotLibrary() {
  if (!testDeviceId.value) { robotNames.value = []; return; }
  try {
    const r = await api(`/api/media/catalog/robot-library?deviceId=${testDeviceId.value}`);
    robotNames.value = r.names || [];
  } catch {
    robotNames.value = [];
  }
}

watch([expressionSearch, expressionCategory], () => { expressionPage.value = 1; });

async function syncCompanionExpressions() {
  try {
    const r = await api('/api/expressions/sync-companion', { method: 'POST', body: {} });
    ElMessage.success(`Companion 表情库已同步：新增 ${r.inserted}，更新 ${r.updated}`);
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

async function importExpressions() {
  try {
    const r = await api('/api/expressions/import-builtin', { method: 'POST', body: {} });
    ElMessage.success(`内置表情已同步：新增 ${r.inserted}，跳过 ${r.skipped}`);
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

function openExpressionUpload() {
  Object.assign(expressionForm, { name: '', expressionKey: '', category: '自定义表情', mood: 'neutral', tags: '', description: '' });
  expressionFile.value = null;
  if (expressionFileInput.value) expressionFileInput.value.value = '';
  expressionUploadVisible.value = true;
}

function onExpressionFile(ev) {
  const file = ev.target.files?.[0];
  if (!file) return;
  expressionFile.value = file;
  if (!expressionForm.name) expressionForm.name = file.name.replace(/\.[^.]+$/, '');
}

async function uploadExpression() {
  if (!expressionFile.value) return;
  uploading.value = true;
  try {
    const bytes = await expressionFile.value.arrayBuffer();
    await api('/api/expressions', {
      method: 'POST', body: bytes, rawBody: true,
      headers: {
        'x-filename': encodeURIComponent(expressionFile.value.name),
        'x-name': encodeURIComponent(expressionForm.name),
        'x-key': encodeURIComponent(expressionForm.expressionKey),
        'x-category': encodeURIComponent(expressionForm.category),
        'x-mood': encodeURIComponent(expressionForm.mood),
        'x-tags': encodeURIComponent(expressionForm.tags),
        'x-description': encodeURIComponent(expressionForm.description),
        'Content-Type': 'application/octet-stream',
      },
    });
    ElMessage.success('表情已上传');
    expressionUploadVisible.value = false;
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { uploading.value = false; }
}

function editExpression(e) {
  Object.assign(expressionEdit, { id: e.id, name: e.name, expressionKey: e.expressionKey, category: e.category, mood: e.mood, tags: [...(e.tags || [])], description: e.description, status: e.status });
  expressionEditVisible.value = true;
}

async function saveExpressionEdit() {
  try {
    await api(`/api/expressions/${expressionEdit.id}`, { method: 'PATCH', body: { ...expressionEdit } });
    ElMessage.success('已保存');
    expressionEditVisible.value = false;
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

async function removeExpression(e) {
  try {
    await api(`/api/expressions/${e.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await load();
  } catch (err) { ElMessage.error(err.message); }
}

function openAudioUpload() {
  Object.assign(audioForm, { title: '', category: '未分类', source: '', license: '', tags: '' });
  audioFile.value = null;
  if (audioFileInput.value) audioFileInput.value.value = '';
  audioUploadVisible.value = true;
}

function onAudioFile(ev) {
  const file = ev.target.files?.[0];
  if (!file) return;
  audioFile.value = file;
  if (!audioForm.title) audioForm.title = file.name.replace(/\.[^.]+$/, '');
}

async function uploadAudio() {
  if (!audioFile.value) return;
  uploading.value = true;
  try {
    const bytes = await audioFile.value.arrayBuffer();
    await api('/api/audio-assets', {
      method: 'POST', body: bytes, rawBody: true,
      headers: {
        'x-filename': encodeURIComponent(audioFile.value.name),
        'x-title': encodeURIComponent(audioForm.title),
        'x-category': encodeURIComponent(audioForm.category),
        'x-tags': encodeURIComponent(audioForm.tags),
        'x-source': encodeURIComponent(audioForm.source),
        'x-license': encodeURIComponent(audioForm.license),
        'Content-Type': 'application/octet-stream',
      },
    });
    ElMessage.success('音频已上传');
    audioUploadVisible.value = false;
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { uploading.value = false; }
}

function editAudio(a) {
  Object.assign(audioEdit, { id: a.id, title: a.title, category: a.category, source: a.source, license: a.license, tags: [...(a.tags || [])], status: a.status });
  audioEditVisible.value = true;
}

async function saveAudioEdit() {
  try {
    await api(`/api/audio-assets/${audioEdit.id}`, { method: 'PATCH', body: { ...audioEdit } });
    ElMessage.success('已保存');
    audioEditVisible.value = false;
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

async function removeAudio(a) {
  try {
    await api(`/api/audio-assets/${a.id}`, { method: 'DELETE' });
    ElMessage.success('已删除');
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

async function testExpression(e) {
  resultVisible.value = true;
  result.value = { ok: false, error: '正在下发…' };
  try {
    const r = await api(`/api/expressions/${e.id}/test`, { method: 'POST', body: { deviceId: testDeviceId.value } });
    result.value = { ok: true, detail: `${e.name} · ${e.expressionKey}` };
  } catch (err) {
    result.value = { ok: false, error: err.message, detail: err.data?.code || '' };
  }
}

async function testAudio(a) {
  resultVisible.value = true;
  result.value = { ok: false, error: '正在下发…' };
  try {
    await api(`/api/audio-assets/${a.id}/test`, { method: 'POST', body: { deviceId: testDeviceId.value } });
    result.value = { ok: true, detail: `${a.title} · ${(a.durationMs / 1000).toFixed(1)}s` };
  } catch (err) {
    result.value = { ok: false, error: err.message, detail: err.data?.code || '' };
  }
}

function openMusicUpload() {
  Object.assign(musicForm, { title: '', artist: '', album: '', category: '其他', language: '', mood: '', bpm: 0, source: '', license: '', tags: '', lyrics: '' });
  musicFile.value = null;
  if (musicFileInput.value) musicFileInput.value.value = '';
  musicUploadVisible.value = true;
}

function onMusicFile(ev) {
  const file = ev.target.files?.[0];
  if (!file) return;
  musicFile.value = file;
  if (!musicForm.title) musicForm.title = file.name.replace(/\.[^.]+$/, '');
}

async function uploadMusic() {
  if (!musicFile.value) return;
  uploading.value = true;
  try {
    const bytes = await musicFile.value.arrayBuffer();
    const uploadRes = await api('/api/music-tracks', {
      method: 'POST', body: bytes, rawBody: true,
      headers: {
        'x-filename': encodeURIComponent(musicFile.value.name),
        'x-title': encodeURIComponent(musicForm.title),
        'x-artist': encodeURIComponent(musicForm.artist),
        'x-album': encodeURIComponent(musicForm.album),
        'x-category': encodeURIComponent(musicForm.category),
        'x-language': encodeURIComponent(musicForm.language),
        'x-mood': encodeURIComponent(musicForm.mood),
        'x-bpm': encodeURIComponent(String(musicForm.bpm || 0)),
        'x-tags': encodeURIComponent(musicForm.tags),
        'x-lyrics': encodeURIComponent(musicForm.lyrics),
        'x-source': encodeURIComponent(musicForm.source),
        'x-license': encodeURIComponent(musicForm.license),
        'Content-Type': 'application/octet-stream',
      },
    });
    const synced = uploadRes.sync && uploadRes.sync.ok;
    const idx = uploadRes.index || (uploadRes.sync && uploadRes.sync.index);
    if (!synced) {
      ElMessage.warning(`音乐已上传，机器人同步失败：${(uploadRes.sync && uploadRes.sync.error) || '未同步'}`);
    } else if (idx && idx.ok === false) {
      ElMessage.warning(`音乐已同步，歌名索引未同步：${idx.error || '未知错误'}`);
    } else {
      ElMessage.success('音乐已上传并同步到机器人（含歌名索引）');
    }
    musicUploadVisible.value = false;
    await load();
  } catch (e) { ElMessage.error(e.message); } finally { uploading.value = false; }
}

function editMusic(m) {
  Object.assign(musicEdit, {
    id: m.id, title: m.title, artist: m.artist, album: m.album, category: m.category,
    language: m.language, mood: m.mood, bpm: m.bpm, source: m.source, license: m.license,
    tags: [...(m.tags || [])], lyrics: m.lyrics, status: m.status,
  });
  musicEditVisible.value = true;
}

async function saveMusicEdit() {
  try {
    const r = await api(`/api/music-tracks/${musicEdit.id}`, { method: 'PATCH', body: { ...musicEdit } });
    if (r.index && r.index.ok === false) ElMessage.warning(`已保存，歌名索引未同步：${r.index.error || '未知错误'}`);
    else ElMessage.success('已保存（歌名索引已更新）');
    musicEditVisible.value = false;
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

async function retryMusicIndex() {
  indexSyncing.value = true;
  try {
    const r = await api('/api/music-index/sync', { method: 'POST', body: {} });
    if (r.index && r.index.ok) ElMessage.success(`歌名索引已同步：${r.index.count || 0} 首`);
    else ElMessage.warning(`歌名索引同步失败：${(r.index && r.index.error) || '未知错误'}`);
    await load();
  } catch (e) { ElMessage.error(e.message); }
  finally { indexSyncing.value = false; }
}

async function syncMusic(m) {
  syncingId.value = m.id;
  try {
    const r = await api(`/api/music-tracks/${m.id}/sync`, { method: 'POST', body: {} });
    const idx = r.index || (r.sync && r.sync.index);
    if (!r.sync || !r.sync.ok) ElMessage.warning('同步未完成');
    else if (idx && idx.ok === false) ElMessage.warning(`已同步音频，歌名索引未同步：${idx.error || '未知错误'}`);
    else ElMessage.success(`已同步到机器人：${r.sync.fileName || m.fileName}（含歌名索引）`);
    await load();
  } catch (e) { ElMessage.error(e.message); }
  finally { syncingId.value = null; }
}

async function removeMusic(m) {
  try {
    const r = await api(`/api/music-tracks/${m.id}`, { method: 'DELETE' });
    if (r.index && r.index.ok === false) ElMessage.warning(`已删除，歌名索引未同步：${r.index.error || '未知错误'}`);
    else ElMessage.success('已删除（歌名索引已更新）');
    await load();
  } catch (e) { ElMessage.error(e.message); }
}

async function testMusic(m) {
  resultVisible.value = true;
  result.value = { ok: false, error: '正在下发…' };
  try {
    await api(`/api/music-tracks/${m.id}/test`, { method: 'POST', body: { deviceId: testDeviceId.value } });
    result.value = { ok: true, detail: `${m.title} · ${(m.durationMs / 1000).toFixed(1)}s` };
  } catch (err) {
    result.value = { ok: false, error: err.message, detail: err.data?.code || '' };
  }
}

onMounted(load);
</script>

<style scoped>
.expression-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 14px; margin-top: 14px; }
.expression-card { overflow: hidden; }
.expression-preview { position: relative; height: 150px; background: #f3f7f4; display: grid; place-items: center; overflow: hidden; }
.expression-preview img { width: 100%; height: 100%; object-fit: contain; }
.lottie-tile { font-size: 22px; color: #7b847f; letter-spacing: 1px; }
.kind { position: absolute; top: 8px; right: 8px; font-size: 11px; background: rgba(255,255,255,.85); border-radius: 10px; padding: 2px 8px; color: #4f5a54; }
.expression-body { padding: 12px; }
.expression-title { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.tag-line { display: flex; flex-wrap: wrap; gap: 4px; }
.expression-actions { display: flex; gap: 6px; margin-top: 10px; flex-wrap: wrap; }
</style>
