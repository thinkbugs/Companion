<template>
  <div class="login-wrap">
    <section class="login-brand">
      <div>
        <div class="eyebrow">YUN BAN ZHANG · CONSOLE</div>
        <h1>让每一台机器人<br />都成为云班长</h1>
        <p>
          独立于云班长云平台的控制面：统一管理 Alpha Mini 的场景、角色、知识与记忆，
          发布前可试跑，发布后可回滚，所有操作留痕。
        </p>
        <div class="login-points">
          <span class="login-point"><i></i>场景与角色发布</span>
          <span class="login-point"><i></i>知识合规审核</span>
          <span class="login-point"><i></i>记忆与隐私控制</span>
          <span class="login-point"><i></i>全量操作审计</span>
        </div>
      </div>
      <div class="muted" style="color: #789086; font-size: 12px">
        数据面：Alpha Mini SDK / Shell 双通道 · 控制面独立部署
      </div>
      <svg class="rings" viewBox="0 0 600 600" fill="none" aria-hidden="true">
        <circle cx="300" cy="300" r="120" stroke="#b8843f" stroke-width="1" opacity=".55" />
        <circle cx="300" cy="300" r="180" stroke="#e6d3b3" stroke-width=".8" opacity=".35" stroke-dasharray="2 8" />
        <circle cx="300" cy="300" r="240" stroke="#e6d3b3" stroke-width=".6" opacity=".22" stroke-dasharray="1 12" />
        <circle cx="420" cy="300" r="4" fill="#d9b071" />
        <circle cx="300" cy="120" r="3" fill="#d9b071" opacity=".7" />
        <circle cx="168" cy="360" r="2.5" fill="#d9b071" opacity=".55" />
      </svg>
    </section>

    <section class="login-panel">
      <div class="login-card">
        <h2>登录管理中心</h2>
        <div class="sub">使用管理员分配的账号登录；连续失败 5 次将锁定 10 分钟。</div>
        <el-form @submit.prevent="submit">
          <el-form-item>
            <el-input v-model="username" size="large" placeholder="用户名" autocomplete="username">
              <template #prefix><el-icon><User /></el-icon></template>
            </el-input>
          </el-form-item>
          <el-form-item>
            <el-input v-model="password" size="large" type="password" show-password placeholder="密码" autocomplete="current-password" @keyup.enter="submit">
              <template #prefix><el-icon><Lock /></el-icon></template>
            </el-input>
          </el-form-item>
          <el-button type="primary" size="large" style="width: 100%" :loading="loading" @click="submit">登录</el-button>
        </el-form>
        <div class="login-foot">
          初始账号与口令由部署人员在 <span class="mono">console.config.json</span> 中配置。<br />
          本系统仅面向授权运营人员，所有操作均记录审计日志。
        </div>
      </div>
    </section>
  </div>
</template>

<script setup>
import { ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { useAuth } from '../stores/auth';

const auth = useAuth();
const route = useRoute();
const router = useRouter();
const username = ref('');
const password = ref('');
const loading = ref(false);

async function submit() {
  if (!username.value || !password.value) { ElMessage.warning('请输入用户名和密码'); return; }
  loading.value = true;
  try {
    await auth.login(username.value.trim(), password.value);
    ElMessage.success('登录成功');
    router.replace(route.query.next || '/dashboard');
  } catch (e) {
    ElMessage.error(e.message || '登录失败');
  } finally {
    loading.value = false;
  }
}
</script>
