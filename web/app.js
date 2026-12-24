const tg = window.Telegram?.WebApp;
if (tg) {
  tg.ready();
  tg.expand();
}

const initData = tg?.initData || '';
const chatHistory = [];

const balanceValueEl = document.getElementById('balance-value');
const errorBannerEl = document.getElementById('error-banner');
const modelSelectEl = document.getElementById('chat-model-select');
const chatMessagesEl = document.getElementById('chat-messages');
const chatFormEl = document.getElementById('chat-form');
const chatInputEl = document.getElementById('chat-input');
const chatSubmitEl = document.getElementById('chat-submit');

const imageFormEl = document.getElementById('image-form');
const imagePromptEl = document.getElementById('image-prompt');
const imageSizeEl = document.getElementById('image-size');
const imageSubmitEl = document.getElementById('image-submit');
const imageResultEl = document.getElementById('image-result');

const videoFormEl = document.getElementById('video-form');
const videoPromptEl = document.getElementById('video-prompt');
const videoDurationEl = document.getElementById('video-duration');
const videoAspectEl = document.getElementById('video-aspect');
const videoSubmitEl = document.getElementById('video-submit');
const videoStatusEl = document.getElementById('video-status');
const videoResultEl = document.getElementById('video-result');

function showError(msg) {
  if (!msg) {
    errorBannerEl.classList.add('hidden');
    errorBannerEl.textContent = '';
    return;
  }
  errorBannerEl.textContent = msg;
  errorBannerEl.classList.remove('hidden');
}

function updateQuota(quota) {
  if (quota && typeof quota.totalCredits === 'number') {
    balanceValueEl.textContent = String(quota.totalCredits);
  }
}

async function apiFetch(path, options = {}) {
  const headers = {
    'content-type': 'application/json',
    ...(initData ? { 'x-telegram-init-data': initData } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Ошибка запроса (${res.status})`);
  }
  return data;
}

function appendChatBubble(role, text) {
  const node = document.createElement('div');
  node.className = `msg ${role}`;
  node.textContent = text;
  chatMessagesEl.appendChild(node);
  chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
}

// Tabs switching
document.querySelectorAll('.tab').forEach(btn => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.tab;
    document.querySelectorAll('.tab').forEach(t => {
      const active = t.dataset.tab === target;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.panel').forEach(p => {
      p.classList.toggle('active', p.id === `panel-${target}`);
    });
    showError('');
  });
});

async function bootstrap() {
  try {
    const { models } = await apiFetch('/api/models', { method: 'GET' });
    const chatModels = models.filter(m => m.capability === 'chat');
    modelSelectEl.replaceChildren();
    for (const m of chatModels) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = `${m.label} (${m.cost} кр.) — ${m.description}`;
      modelSelectEl.appendChild(opt);
    }

    const quotaRes = await apiFetch('/api/quota', { method: 'GET' });
    updateQuota(quotaRes.quota);
  } catch (err) {
    showError(err.message);
  }
}

chatFormEl.addEventListener('submit', async evt => {
  evt.preventDefault();
  showError('');
  const prompt = chatInputEl.value.trim();
  if (!prompt) return;

  const model = modelSelectEl.value || 'deepseek-v4-1-flash';
  chatHistory.push({ role: 'user', content: prompt });
  appendChatBubble('user', prompt);
  chatInputEl.value = '';
  chatSubmitEl.disabled = true;

  try {
    const data = await apiFetch('/api/chat', {
      method: 'POST',
      body: JSON.stringify({ model, messages: chatHistory.slice(-10) }),
    });
    chatHistory.push({ role: 'assistant', content: data.text });
    appendChatBubble('assistant', data.text || '(пустой ответ)');
    updateQuota(data.quota);
  } catch (err) {
    showError(err.message);
  } finally {
    chatSubmitEl.disabled = false;
  }
});

imageFormEl.addEventListener('submit', async evt => {
  evt.preventDefault();
  showError('');
  const prompt = imagePromptEl.value.trim();
  if (!prompt) return;

  imageSubmitEl.disabled = true;
  imageSubmitEl.textContent = 'Генерирую...';
  try {
    const data = await apiFetch('/api/image', {
      method: 'POST',
      body: JSON.stringify({
        model: 'Doubao-Seedream-5.0-pro',
        prompt,
        size: imageSizeEl.value,
      }),
    });
    updateQuota(data.quota);

    imageResultEl.replaceChildren();
    const img = document.createElement('img');
    img.alt = prompt;
    img.src = data.url || (data.b64Json ? `data:image/png;base64,${data.b64Json}` : '');
    imageResultEl.appendChild(img);
    imageResultEl.classList.remove('hidden');
  } catch (err) {
    showError(err.message);
  } finally {
    imageSubmitEl.disabled = false;
    imageSubmitEl.textContent = 'Сгенерировать (8 кр.)';
  }
});

async function pollVideoTask(taskId) {
  for (let attempt = 0; attempt < 60; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 4000));
    const status = await apiFetch(`/api/video/${encodeURIComponent(taskId)}`, { method: 'GET' });
    videoStatusEl.textContent = `Задача ${taskId}: статус «${status.status}» (${status.progress || 0}%)`;

    if (status.status === 'succeeded' && status.videoUrl) {
      videoResultEl.replaceChildren();
      const video = document.createElement('video');
      video.src = status.videoUrl;
      video.controls = true;
      video.playsInline = true;
      videoResultEl.appendChild(video);
      videoResultEl.classList.remove('hidden');
      return;
    }
    if (status.status === 'failed') {
      throw new Error(status.error || 'Генерация видео завершилась с ошибкой');
    }
  }
  throw new Error('Таймаут ожидания генерации видео. Проверьте статус позже.');
}

videoFormEl.addEventListener('submit', async evt => {
  evt.preventDefault();
  showError('');
  const prompt = videoPromptEl.value.trim();
  if (!prompt) return;

  videoSubmitEl.disabled = true;
  videoSubmitEl.textContent = 'Отправляю задачу...';
  videoStatusEl.classList.remove('hidden');
  videoStatusEl.textContent = 'Создаю асинхронную задачу Seedance 2.5...';

  try {
    const task = await apiFetch('/api/video', {
      method: 'POST',
      body: JSON.stringify({
        model: 'Doubao-Seedance-2.5',
        prompt,
        duration: Number(videoDurationEl.value),
        aspectRatio: videoAspectEl.value,
      }),
    });
    updateQuota(task.quota);
    videoStatusEl.textContent = `Задача ${task.taskId} в очереди (${task.status})...`;
    await pollVideoTask(task.taskId);
  } catch (err) {
    showError(err.message);
  } finally {
    videoSubmitEl.disabled = false;
    videoSubmitEl.textContent = 'Создать видео (25 кр.)';
  }
});

bootstrap();
