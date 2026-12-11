// Variables globales
const DEFAULT_COVER = 'assets/default-cover.png';
const DISCORD_ALLOWED_USER_ID = window.DISCORD_ALLOWED_USER_ID || '684395420004253729';
const DISCORD_CLIENT_ID = window.DISCORD_CLIENT_ID || '1405367857109532732';
const DISCORD_SCOPE = 'identify';
const DISCORD_STORAGE_KEY = 'discordAccessToken';
const DISCORD_REDIRECT_URI =
  window.DISCORD_REDIRECT_URI || `${window.location.origin}${window.location.pathname}`;
const DISCORD_AUTH_BASE = 'https://discord.com/oauth2/authorize';

const GITHUB_OWNER = window.GITHUB_OWNER || 'thegaspygames';
const GITHUB_REPO = window.GITHUB_REPO || 'canciones';
const GITHUB_BRANCH = window.GITHUB_BRANCH || 'main';
const GITHUB_MUSIC_DIR = window.GITHUB_MUSIC_DIR || 'music';
const GITHUB_COVER_DIR = window.GITHUB_COVER_DIR || 'assets/covers';
const GITHUB_METADATA_DIR = window.GITHUB_METADATA_DIR || 'music-metadata';
const GITHUB_METADATA_INDEX_PATH =
  window.GITHUB_METADATA_INDEX_PATH || `${GITHUB_METADATA_DIR}/index.json`;
const GITHUB_API_BASE = 'https://api.github.com';

let songs = [];
let currentPage = 1;
const songsPerPage = 24;

// Variables globales del reproductor
let currentSongIndex = 0;
let isPlaying = false;
let shuffleEnabled = false;
let repeatMode = 'all';
let playRequest = 0;
let shuffleHistory = [];
let shuffleRemaining = [];
function resetShuffleBag() { shuffleRemaining = songs.map((_,i)=>i).filter(i=>i!==currentSongIndex); }

// Mitigar errores de extensiones externas que esperan `chrome.runtime.sendMessage`
if (typeof window !== 'undefined') {
  if (!window.chrome) {
    window.chrome = {};
  }
  if (!window.chrome.runtime) {
    window.chrome.runtime = {};
  }
  if (typeof window.chrome.runtime.sendMessage !== 'function') {
    window.chrome.runtime.sendMessage = () => {};
  }
}
let music, musicButton, currentSongElement, playlist;

// Función para formatear el tamaño del archivo
function formatFileSize(bytes) {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function slugify(value) {
  return value
    .normalize('NFD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .toLowerCase();
}

function extractExtension(fileName, fallback = '') {
  const match = /\.([^.]+)$/.exec(fileName || '');
  return match ? match[1].toLowerCase() : fallback;
}

function uint8ArrayToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, chunk);
  }
  return btoa(binary);
}

function arrayBufferToBase64(buffer) {
  return uint8ArrayToBase64(new Uint8Array(buffer));
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        resolve(arrayBufferToBase64(reader.result));
      } catch (error) {
        reject(error);
      }
    };
    reader.onerror = () => reject(reader.error || new Error('No se pudo leer el archivo.'));
    reader.readAsArrayBuffer(file);
  });
}

function encodeStringToBase64(value) {
  if (typeof TextEncoder !== 'undefined') {
    const encoder = new TextEncoder();
    return uint8ArrayToBase64(encoder.encode(value));
  }
  return btoa(unescape(encodeURIComponent(value)));
}

function decodeBase64ToString(base64Value) {
  const binary = atob(base64Value);
  if (typeof TextDecoder !== 'undefined') {
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }
  return decodeURIComponent(escape(binary));
}

function beginDiscordLogin() {
  try {
    const params = new URLSearchParams({
      response_type: 'token',
      client_id: DISCORD_CLIENT_ID,
      scope: DISCORD_SCOPE,
      redirect_uri: DISCORD_REDIRECT_URI,
      prompt: 'consent'
    });

    window.location.href = `${DISCORD_AUTH_BASE}?${params.toString()}`;
  } catch (error) {
    console.error('No se pudo iniciar la autenticación con Discord:', error);
    updateDiscordStatus('No se pudo iniciar la autenticación con Discord. Intenta nuevamente.', 'error');
  }
}

function buildRawGitHubUrl(path) {
  const encodedPath = path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/${GITHUB_BRANCH}/${encodedPath}`;
}

function resolveRepoAsset(path, fallback) {
  if (!path) return fallback;
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  return buildRawGitHubUrl(path);
}

function isGitHubConfigured() {
  if (
    !GITHUB_OWNER ||
    !GITHUB_REPO ||
    !GITHUB_BRANCH ||
    !GITHUB_MUSIC_DIR ||
    !GITHUB_COVER_DIR ||
    !GITHUB_METADATA_DIR
  ) {
    return {
      valid: false,
      reason: 'Configura los datos de GitHub en assets/config.js para habilitar las subidas seguras.'
    };
  }
  return { valid: true };
}

async function githubRequest(path, { method = 'GET', token, body } = {}) {
  const headers = {
    Accept: 'application/vnd.github+json'
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  if (body) {
    headers['Content-Type'] = 'application/json';
  }

  const response = await fetch(`${GITHUB_API_BASE}/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });

  if (!response.ok) {
    let details = '';
    try {
      const errorPayload = await response.json();
      details = errorPayload?.message ? `: ${errorPayload.message}` : '';
    } catch (parseError) {
      details = `: ${response.statusText}`;
    }
    throw new Error(`GitHub respondió ${response.status}${details}`);
  }

  return response.json();
}

async function fetchGitHubDirectory(path) {
  const url = `${GITHUB_API_BASE}/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${path}?ref=${encodeURIComponent(
    GITHUB_BRANCH
  )}&cacheBust=${Date.now()}`;
  const response = await fetch(url, {
    headers: { Accept: 'application/vnd.github+json' }
  });

  if (response.status === 404) {
    return [];
  }

  if (!response.ok) {
    const text = await response.text();
    throw new Error(
      `GitHub respondió ${response.status} al listar ${path}${text ? `: ${text}` : ''}`
    );
  }

  const payload = await response.json();
  return Array.isArray(payload) ? payload : [];
}

function normalizeMetadataSong(data) {
  if (!data || typeof data !== 'object') {
    return null;
  }

  const normalized = {
    ...data,
    file: resolveRepoAsset(data.file, ''),
    cover: resolveRepoAsset(data.cover, DEFAULT_COVER)
  };

  return normalized.file ? normalized : null;
}

async function fetchMetadataIndexSongs() {
  if (!GITHUB_METADATA_INDEX_PATH) {
    return [];
  }

  const candidates = [];

  if (GITHUB_OWNER && GITHUB_REPO && GITHUB_BRANCH) {
    try {
      const remoteUrl = new URL(buildRawGitHubUrl(GITHUB_METADATA_INDEX_PATH));
      remoteUrl.searchParams.set('cacheBust', Date.now().toString());
      candidates.push(remoteUrl.toString());
    } catch (error) {
      console.warn('No se pudo construir la URL remota del índice de metadata.', error);
    }
  }

  try {
    const localUrl = new URL(GITHUB_METADATA_INDEX_PATH, window.location.href);
    localUrl.searchParams.set('cacheBust', Date.now().toString());
    if (!candidates.includes(localUrl.toString())) {
      candidates.push(localUrl.toString());
    }
  } catch (error) {
    console.warn('No se pudo construir la URL local del índice de metadata.', error);
  }

  let payload = null;
  let lastError = null;

  for (const candidate of candidates) {
    try {
      const response = await fetch(candidate, { cache: 'no-store' });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      payload = await response.json();
      break;
    } catch (error) {
      lastError = error;
    }
  }

  if (!payload) {
    if (lastError) {
      throw new Error(
        `No se pudo leer el índice de metadata (${lastError.message || lastError}).`
      );
    }
    throw new Error('No se pudo leer el índice de metadata.');
  }

  const songsFromIndex = Array.isArray(payload?.songs)
    ? payload.songs.map(normalizeMetadataSong).filter(Boolean)
    : [];

  if (!songsFromIndex.length) {
    return [];
  }

  return songsFromIndex.sort((a, b) => {
    const dateA = new Date(a.date || 0).getTime();
    const dateB = new Date(b.date || 0).getTime();
    return dateB - dateA;
  });
}

async function fetchMetadataSongsFromDirectory() {
  const directoryEntries = await fetchGitHubDirectory(GITHUB_METADATA_DIR);
  const metadataFiles = directoryEntries.filter((entry) => {
    if (entry.type !== 'file') return false;
    const lowerName = entry.name.toLowerCase();
    if (!lowerName.endsWith('.json')) return false;
    return lowerName !== 'index.json';
  });

  if (!metadataFiles.length) {
    return [];
  }

  const limitedParallelism = 4;
  const songsFromMetadata = [];
  for (let i = 0; i < metadataFiles.length; i += limitedParallelism) {
    const chunk = metadataFiles.slice(i, i + limitedParallelism);
    const chunkResults = await Promise.all(
      chunk.map(async (entry) => {
        const downloadUrl = entry.download_url || buildRawGitHubUrl(`${GITHUB_METADATA_DIR}/${entry.name}`);
        const response = await fetch(`${downloadUrl}?cacheBust=${Date.now()}`);
        if (!response.ok) {
          console.warn(`No se pudo leer metadata ${entry.name}:`, response.status);
          return null;
        }

        try {
          const data = await response.json();
          const normalized = normalizeMetadataSong(data);
          if (normalized && !normalized.metadataPath) {
            normalized.metadataPath = `${GITHUB_METADATA_DIR}/${entry.name}`;
          }
          return normalized;
        } catch (error) {
          console.warn(`No se pudo parsear metadata ${entry.name}:`, error);
          return null;
        }
      })
    );
    songsFromMetadata.push(...chunkResults.filter(Boolean));
  }

  return songsFromMetadata.sort((a, b) => {
    const dateA = new Date(a.date || 0).getTime();
    const dateB = new Date(b.date || 0).getTime();
    return dateB - dateA;
  });
}

async function fetchMetadataSongs() {
  if (!GITHUB_OWNER || !GITHUB_REPO || !GITHUB_BRANCH || !GITHUB_METADATA_DIR) {
    return [];
  }

  try {
    const songsFromIndex = await fetchMetadataIndexSongs();
    if (songsFromIndex.length) {
      return songsFromIndex;
    }
    console.warn('El índice de metadata está vacío. Se intentará leer archivo por archivo.');
  } catch (error) {
    console.warn('No se pudo cargar el índice de metadata. Se leerán los archivos individuales.', error);
  }

  return fetchMetadataSongsFromDirectory();
}

async function fetchGitHubFile(path, token) {
  return githubRequest(`${path}?ref=${encodeURIComponent(GITHUB_BRANCH)}`, { token });
}

async function putGitHubFile(path, base64Content, token, message, sha) {
  const body = {
    message,
    content: base64Content,
    branch: GITHUB_BRANCH
  };

  if (sha) {
    body.sha = sha;
  }

  return githubRequest(path, {
    method: 'PUT',
    token,
    body
  });
}

async function fetchGitHubJson(path, token) {
  const payload = await fetchGitHubFile(path, token);
  const decoded = decodeBase64ToString(payload.content);
  return {
    sha: payload.sha,
    json: JSON.parse(decoded)
  };
}

async function updateMetadataIndexFile(newSongEntry, token, commitMessage) {
  if (!GITHUB_METADATA_INDEX_PATH) {
    return;
  }

  let currentIndex = { songs: [] };
  let currentSha;

  try {
    const existingIndex = await fetchGitHubJson(GITHUB_METADATA_INDEX_PATH, token);
    currentIndex = existingIndex.json || { songs: [] };
    currentSha = existingIndex.sha;
  } catch (error) {
    if (!`${error?.message || ''}`.includes('404')) {
      throw error;
    }
  }

  if (!Array.isArray(currentIndex.songs)) {
    currentIndex.songs = [];
  }

  currentIndex.songs = currentIndex.songs.filter(
    (song) => song.file !== newSongEntry.file && song.id !== newSongEntry.id
  );
  currentIndex.songs.unshift(newSongEntry);

  const updatedIndexContent = `${JSON.stringify(currentIndex, null, 2)}\n`;
  const indexMessage = commitMessage
    ? `${commitMessage} (actualizar índice metadata)`
    : `Actualizar índice de metadata con ${newSongEntry.title}`;

  await putGitHubFile(
    GITHUB_METADATA_INDEX_PATH,
    encodeStringToBase64(updatedIndexContent),
    token,
    indexMessage,
    currentSha
  );
}

function populateSelectOptions(select, values, defaultLabel) {
  if (!select) return;

  const previousValue = select.value;
  select.innerHTML = '';

  const defaultOption = document.createElement('option');
  defaultOption.value = 'all';
  defaultOption.textContent = defaultLabel;
  select.appendChild(defaultOption);

  values.forEach((value) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = value;
    select.appendChild(option);
  });

  if (values.includes(previousValue)) {
    select.value = previousValue;
  }
}

function updateDiscordStatus(message, type = '') {
  const statusElements = [
    document.getElementById('discordStatus'),
    document.getElementById('discordBannerStatus')
  ].filter(Boolean);

  statusElements.forEach((element) => {
    element.textContent = message;
    element.classList.remove('error', 'success');
    if (type) {
      element.classList.add(type);
    }
  });
}

function setCreatorSectionVisible(isVisible) {
  const creatorSection = document.getElementById('creator-tools');
  if (!creatorSection) return;

  creatorSection.classList.toggle('hidden', !isVisible);
  creatorSection.setAttribute('aria-hidden', isVisible ? 'false' : 'true');
}

function setLoginBannerVisible(isVisible) {
  const banner = document.getElementById('discordGateBanner');
  if (!banner) return;

  banner.classList.toggle('hidden', !isVisible);
  banner.setAttribute('aria-hidden', isVisible ? 'false' : 'true');
}

function formatDiscordDisplayName(profile) {
  if (!profile) return 'usuario';
  if (profile.global_name) return profile.global_name;
  if (profile.discriminator && profile.discriminator !== '0') {
    return `${profile.username}#${profile.discriminator}`;
  }
  return profile.username || 'usuario';
}

function toggleUploadVisibility(isVisible) {
  const uploadWrapper = document.getElementById('uploadWrapper');
  if (!uploadWrapper) return;

  uploadWrapper.classList.toggle('hidden', !isVisible);
  uploadWrapper.setAttribute('aria-hidden', isVisible ? 'false' : 'true');
  setUploadFormEnabled(isVisible);
}

function setUploadFormEnabled(isEnabled) {
  const uploadForm = document.getElementById('uploadForm');
  if (!uploadForm) return;

  uploadForm
    .querySelectorAll('input, button, select, textarea')
    .forEach((element) => {
      element.disabled = !isEnabled;
    });
}

function isDiscordOAuthConfigured() {
  if (!DISCORD_CLIENT_ID || DISCORD_CLIENT_ID === 'REEMPLAZA_CON_TU_CLIENT_ID') {
    return {
      valid: false,
      reason: 'Configura tu CLIENT ID de Discord en assets/config.js para habilitar el acceso.'
    };
  }

  if (
    !DISCORD_REDIRECT_URI ||
    DISCORD_REDIRECT_URI.startsWith('file://') ||
    DISCORD_REDIRECT_URI === 'null' ||
    DISCORD_REDIRECT_URI === 'undefined'
  ) {
    return {
      valid: false,
      reason: 'Debes alojar la página con HTTPS y definir un redirect URI autorizado para Discord.'
    };
  }

  return { valid: true };
}

function storeDiscordToken(token, expiresInSeconds, refreshToken) {
  if (!token) return;
  const expiresAt = Date.now() + (Number(expiresInSeconds) || 3600) * 1000;
  const payload = JSON.stringify({
    token,
    expiresAt,
    refreshToken: refreshToken || null
  });
  sessionStorage.setItem(DISCORD_STORAGE_KEY, payload);
}

function readStoredDiscordToken() {
  const raw = sessionStorage.getItem(DISCORD_STORAGE_KEY);
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw);
    if (!parsed.token || !parsed.expiresAt) return null;
    if (Date.now() >= parsed.expiresAt) {
      sessionStorage.removeItem(DISCORD_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch (error) {
    console.warn('No se pudo leer el token de Discord:', error);
    sessionStorage.removeItem(DISCORD_STORAGE_KEY);
    return null;
  }
}

function clearDiscordToken() {
  sessionStorage.removeItem(DISCORD_STORAGE_KEY);
}

function cleanDiscordOAuthParams() {
  const url = new URL(window.location.href);
  ['code', 'state', 'error', 'error_description'].forEach((param) => {
    url.searchParams.delete(param);
  });

  const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));
  [
    'access_token',
    'token_type',
    'expires_in',
    'scope',
    'state',
    'error',
    'error_description'
  ].forEach((param) => {
    hashParams.delete(param);
  });

  const newSearch = url.searchParams.toString();
  const newHash = hashParams.toString();
  const newUrl = `${url.pathname}${newSearch ? `?${newSearch}` : ''}${newHash ? `#${newHash}` : ''}`;

  if (history.replaceState) {
    history.replaceState(null, document.title, newUrl);
  } else {
    if (newSearch !== window.location.search.replace(/^[?]/, '')) {
      window.location.search = newSearch ? `?${newSearch}` : '';
    }
    if (newHash !== window.location.hash.replace(/^#/, '')) {
      window.location.hash = newHash ? `#${newHash}` : '';
    }
  }
}

async function handleDiscordRedirect() {
  const url = new URL(window.location.href);
  const hash = url.hash.replace(/^#/, '');
  const hashParams = new URLSearchParams(hash);

  const error = url.searchParams.get('error') || hashParams.get('error');
  const errorDescription = url.searchParams.get('error_description') || hashParams.get('error_description');

  if (!error && !hashParams.has('access_token')) {
    return null;
  }

  if (error) {
    const details = decodeURIComponent(errorDescription || error);
    updateDiscordStatus(`Discord canceló la autorización: ${details}`, 'error');
    cleanDiscordOAuthParams();
    clearDiscordToken();
    return null;
  }

  const accessToken = hashParams.get('access_token');
  if (!accessToken) {
    cleanDiscordOAuthParams();
    return null;
  }

  const expiresIn = Number(hashParams.get('expires_in')) || 3600;
  storeDiscordToken(accessToken, expiresIn, null);
  cleanDiscordOAuthParams();
  return accessToken;
}

async function fetchDiscordProfile(token) {
  const response = await fetch('https://discord.com/api/users/@me', {
    headers: {
      Authorization: `Bearer ${token}`
    }
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Discord respondió ${response.status}: ${errorText}`);
  }

  return response.json();
}

async function initializeDiscordGate() {
  const loginButton = document.getElementById('discordLoginButton');
  const logoutButton = document.getElementById('discordLogoutButton');
  const configCheck = isDiscordOAuthConfigured();

  setCreatorSectionVisible(false);
  setLoginBannerVisible(true);
  toggleUploadVisibility(false);
  updateDiscordStatus('Conéctate con Discord para acceder al panel privado.');

  if (!loginButton) return;

  if (!configCheck.valid) {
    loginButton.disabled = true;
    logoutButton?.setAttribute('disabled', 'true');
    updateDiscordStatus(configCheck.reason, 'error');
    return;
  }

  loginButton.addEventListener('click', () => {
    beginDiscordLogin();
  });

  logoutButton?.addEventListener('click', () => {
    clearDiscordToken();
    setCreatorSectionVisible(false);
    setLoginBannerVisible(true);
    toggleUploadVisibility(false);
    updateDiscordStatus('Sesión cerrada. Conéctate nuevamente para subir canciones.');
    loginButton.disabled = false;
    logoutButton?.removeAttribute('disabled');
  });

  const redirectedToken = await handleDiscordRedirect();
  const storedSession = readStoredDiscordToken();
  const token = redirectedToken || storedSession?.token;
  if (!token) {
    loginButton.disabled = false;
    setCreatorSectionVisible(false);
    setLoginBannerVisible(true);
    return;
  }

  try {
    updateDiscordStatus('Verificando tu cuenta de Discord...');
    const profile = await fetchDiscordProfile(token);

    if (profile.id !== DISCORD_ALLOWED_USER_ID) {
      updateDiscordStatus(
        'Esta cuenta de Discord no coincide con la autorizada para administrar las canciones.',
        'error'
      );
      clearDiscordToken();
      loginButton.disabled = false;
      setCreatorSectionVisible(false);
      setLoginBannerVisible(true);
      return;
    }

    loginButton.disabled = true;
    setLoginBannerVisible(false);
    setCreatorSectionVisible(true);
    logoutButton?.removeAttribute('disabled');

    const githubCheck = isGitHubConfigured();
    if (!githubCheck.valid) {
      toggleUploadVisibility(false);
      updateDiscordStatus(
        `Acceso concedido, pero ${githubCheck.reason}`,
        'error'
      );
      return;
    }

    toggleUploadVisibility(true);
    updateDiscordStatus(`Acceso concedido. Bienvenido, ${formatDiscordDisplayName(profile)}.`, 'success');
  } catch (error) {
    console.error('Error al validar el token de Discord:', error);
    updateDiscordStatus('No se pudo verificar tu cuenta de Discord. Intenta nuevamente.', 'error');
    clearDiscordToken();
    loginButton.disabled = false;
    setCreatorSectionVisible(false);
    setLoginBannerVisible(true);
  }
}

function updateFilters() {
  const genreSelect = document.getElementById('genre-filter');
  const modelSelect = document.getElementById('model-filter');

  const genres = Array.from(new Set(
    songs
      .map((song) => song.genre)
      .filter((genre) => typeof genre === 'string' && genre.trim() !== '')
  )).sort((a, b) => a.localeCompare(b, 'es'));

  const models = Array.from(new Set(
    songs
      .map((song) => song.aiModel)
      .filter((model) => typeof model === 'string' && model.trim() !== '')
  )).sort((a, b) => a.localeCompare(b, 'es'));

  populateSelectOptions(genreSelect, genres, 'Todos los géneros');
  populateSelectOptions(modelSelect, models, 'Todos los modelos');
}

function showUploadStatus(message, status = '') {
  const statusElement = document.getElementById('uploadStatus');
  if (!statusElement) return;

  statusElement.textContent = message;
  statusElement.classList.remove('error', 'success');
  if (status) {
    statusElement.classList.add(status);
  }
}

function formatTitleFromFileName(fileName) {
  return fileName
    .replace(/\.[^/.]+$/, '')
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Inicializar variables del reproductor
function formatPlaybackTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const s = Math.floor(seconds);
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor(s % 3600 / 60);
  const rest = String(s % 60).padStart(2, '0');
  return hours ? hours + ':' + String(minutes).padStart(2, '0') + ':' + rest : minutes + ':' + rest;
}

function playerStatus(message = '') {
  const status = document.getElementById('playerStatus');
  if (status) status.textContent = message;
}

function setPlayerIcon(button, name, label) {
  if (!button) return;
  const use = button.querySelector('use');
  if (use) use.setAttribute('href', '#icon-' + name);
  button.setAttribute('aria-label', label);
  button.title = label;
}

function updatePlayerState() {
  if (!music) return;
  isPlaying = !music.paused && !music.ended;
  setPlayerIcon(musicButton, isPlaying ? 'pause' : 'play', isPlaying ? 'Pausar' : 'Reproducir');
  document.querySelector('.audio-player')?.classList.toggle('is-playing', isPlaying);
  const hasTrack = !!songs[currentSongIndex];
  for (const id of ['musicToggle','previousTrack','nextTrack','shuffleToggle','repeatToggle']) {
    const button = document.getElementById(id);
    if (button) button.disabled = !hasTrack;
  }
  if ('mediaSession' in navigator) {
    try { navigator.mediaSession.playbackState = hasTrack ? (isPlaying ? 'playing' : 'paused') : 'none'; } catch {}
  }
}

function updatePlaybackTime() {
  if (!music) return;
  const duration = Number.isFinite(music.duration) && music.duration > 0 ? music.duration : 0;
  const seek = document.getElementById('seekTrack');
  const current = Math.min(duration, Math.max(0, music.currentTime || 0));
  if (seek) {
    seek.disabled = !duration;
    seek.max = String(duration || 1);
    seek.value = String(current);
    seek.style.setProperty('--range-fill', (duration ? current / duration * 100 : 0) + '%');
    seek.setAttribute('aria-valuetext', formatPlaybackTime(current) + ' de ' + formatPlaybackTime(duration));
  }
  document.getElementById('elapsedTime').textContent = formatPlaybackTime(current);
  document.getElementById('durationTime').textContent = duration ? formatPlaybackTime(duration) : '–:––';
  if (duration && 'mediaSession' in navigator && navigator.mediaSession.setPositionState) {
    try { navigator.mediaSession.setPositionState({duration, playbackRate:music.playbackRate, position:current}); } catch {}
  }
}

function updateVolumeUI() {
  const volume = document.getElementById('volumeTrack');
  if (!volume || !music) return;
  const value = music.muted ? 0 : music.volume;
  volume.value = String(value);
  volume.style.setProperty('--range-fill', value * 100 + '%');
  volume.setAttribute('aria-valuetext', Math.round(value * 100) + '%');
  setPlayerIcon(document.getElementById('muteToggle'), value === 0 ? 'mute' : 'volume', value === 0 ? 'Activar sonido' : 'Silenciar');
}

function updatePlaybackModes() {
  const shuffle = document.getElementById('shuffleToggle');
  shuffle.setAttribute('aria-pressed', String(shuffleEnabled));
  const repeat = document.getElementById('repeatToggle');
  repeat.setAttribute('aria-pressed', String(repeatMode !== 'off'));
  setPlayerIcon(repeat, repeatMode === 'one' ? 'repeat-one' : 'repeat', 'Repetición: ' + ({off:'desactivada', all:'todas', one:'una canción'}[repeatMode]));
}

function initializePlayerElements() {
  music = document.getElementById('bgMusic');
  musicButton = document.getElementById('musicToggle');
  currentSongElement = document.getElementById('currentSong');
  playlist = document.getElementById('playlist');
  if (!music) return;
  const seek = document.getElementById('seekTrack');
  const volume = document.getElementById('volumeTrack');
  seek.addEventListener('input', () => {
    if (Number.isFinite(music.duration) && music.duration > 0) {
      music.currentTime = Math.min(music.duration, Math.max(0, Number(seek.value)));
      updatePlaybackTime();
    }
  });
  volume.addEventListener('input', () => {
    music.muted = false;
    music.volume = Number(volume.value);
    updateVolumeUI();
    try { localStorage.setItem('gaspy-player-volume', String(music.volume)); } catch {}
  });
  document.getElementById('muteToggle').addEventListener('click', () => {
    if (music.volume === 0) { music.volume = .5; music.muted = false; }
    else music.muted = !music.muted;
    updateVolumeUI();
  });
  try {
    const saved = localStorage.getItem('gaspy-player-volume');
    if (saved !== null && Number.isFinite(Number(saved))) music.volume = Math.min(1, Math.max(0, Number(saved)));
  } catch {}
  document.getElementById('shuffleToggle').addEventListener('click', () => {
    shuffleEnabled = !shuffleEnabled;
    shuffleHistory = [];
    resetShuffleBag();
    updatePlaybackModes();
  });
  document.getElementById('repeatToggle').addEventListener('click', () => {
    repeatMode = ({off:'all',all:'one',one:'off'})[repeatMode];
    updatePlaybackModes();
  });
  for (const type of ['timeupdate','loadedmetadata','durationchange','emptied','seeked']) music.addEventListener(type, updatePlaybackTime);
  for (const type of ['play','playing','pause','ended','emptied']) music.addEventListener(type, updatePlayerState);
  music.addEventListener('playing', () => playerStatus());
  music.addEventListener('waiting', () => { if (!music.paused) playerStatus('Cargando audio…'); });
  music.addEventListener('volumechange', updateVolumeUI);
  music.addEventListener('error', () => { if (music.getAttribute('src')) playerStatus('No se pudo cargar el audio. Puedes intentar otra canción.'); updatePlayerState(); });
  music.addEventListener('ended', () => {
    if (repeatMode === 'one') { music.currentTime = 0; startPlayback(); }
    else advanceTrack(1, true);
  });
  document.getElementById('playerCover').addEventListener('error', function(){ if (!this.src.endsWith('/' + DEFAULT_COVER)) this.src = DEFAULT_COVER; });
  if ('mediaSession' in navigator) {
    for (const [action, handler] of Object.entries({
      play: () => startPlayback(), pause: () => pausePlayback(),
      previoustrack: () => previousSong(), nexttrack: () => nextSong(),
      seekto: ({seekTime}) => { if (Number.isFinite(seekTime) && Number.isFinite(music.duration)) music.currentTime = Math.max(0, Math.min(seekTime, music.duration)); }
    })) { try { navigator.mediaSession.setActionHandler(action, handler); } catch {} }
  }
  updatePlayerState(); updatePlaybackTime(); updateVolumeUI(); updatePlaybackModes();
}

// Cargar canciones desde la metadata en GitHub
async function loadSongs() {
  const musicGrid = document.querySelector('.music-grid');

  try {
    console.log('Intentando cargar metadata de canciones desde GitHub...');
    const metadataSongs = await fetchMetadataSongs();
    if (!metadataSongs.length) {
      throw new Error('No se encontraron canciones en la metadata remota.');
    }

    console.log(`Se obtuvieron ${metadataSongs.length} canciones desde la metadata.`);
    songs = metadataSongs;
    refreshInterface({ resetPage: true });
  } catch (error) {
    console.error('Error cargando las canciones desde la metadata:', error);
    songs = [];
    refreshInterface({ resetPage: true });
    if (musicGrid) {
      musicGrid.innerHTML = `
        <div class="error-message">
          No se pudieron cargar las canciones desde GitHub.<br>
          Detalles del error: ${error.message}
        </div>
      `;
    }
  }
}

// Filtros y búsqueda
function filterSongs(searchTerm = '', genre = 'all', model = 'all') {
  return songs.filter(song => {
    const title = song.title || '';
    const songGenre = song.genre || '';
    const songModel = song.aiModel || '';
    const matchesSearch = title.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesGenre = genre === 'all' || songGenre === genre;
    const matchesModel = model === 'all' || songModel === model;
    return matchesSearch && matchesGenre && matchesModel;
  });
}

// Paginación
function updatePagination() {
  const filteredSongs = filterSongs(
    document.querySelector('#search-input')?.value || '',
    document.querySelector('#genre-filter')?.value || 'all',
    document.querySelector('#model-filter')?.value || 'all'
  );

  const totalPages = Math.max(1, Math.ceil(filteredSongs.length / songsPerPage));
  if (currentPage > totalPages) {
    currentPage = totalPages;
  }
  const paginationContainer = document.querySelector('.pagination');

  if (paginationContainer) {
    paginationContainer.innerHTML = `
      <button onclick="changePage('prev')" ${currentPage === 1 ? 'disabled' : ''}>
        Anterior
      </button>
      <span>Página ${currentPage} de ${totalPages}</span>
      <button onclick="changePage('next')" ${currentPage === totalPages ? 'disabled' : ''}>
        Siguiente
      </button>
    `;
  }
  
  return filteredSongs.slice((currentPage - 1) * songsPerPage, currentPage * songsPerPage);
}

// Generar tarjetas de música
function generateMusicCards() {
  console.log('Generando tarjetas de música...');
  const musicGrid = document.querySelector('.music-grid');
  if (!musicGrid) {
    console.error('No se encontró el elemento .music-grid');
    return;
  }
  
  const displayedSongs = updatePagination();
  console.log('Canciones a mostrar:', displayedSongs.length);
  
  musicGrid.innerHTML = '';
  if (displayedSongs.length === 0) {
    musicGrid.innerHTML = '<div class="error-message">No hay canciones para mostrar</div>';
    return;
  }

  // Precarga de la imagen por defecto
  const defaultImage = new Image();
  defaultImage.src = DEFAULT_COVER;

  displayedSongs.forEach((song) => {
    // Encontrar el índice real en el array completo de canciones
    const realIndex = songs.findIndex(s => s.id === song.id);
    const fallbackIndex = songs.indexOf(song);
    const songIndex = realIndex !== -1 ? realIndex : Math.max(fallbackIndex, 0);
    const card = document.createElement('article');
    card.className = 'music-card';
    const imageButton = document.createElement('button');
    imageButton.type = 'button';
    imageButton.className = 'card-image';
    imageButton.setAttribute('aria-label','Reproducir ' + (song.title || 'canción'));
    const image = document.createElement('img');
    image.src = song.cover || DEFAULT_COVER;
    image.alt = '';
    image.loading = 'lazy';
    image.addEventListener('error', () => { image.src = DEFAULT_COVER; image.classList.add('default-cover'); }, {once:true});
    const overlay = document.createElement('span');
    overlay.className = 'play-overlay';
    const icon = document.createElement('span');
    icon.className = 'play-icon';
    icon.textContent = '▶';
    overlay.append(icon);
    imageButton.append(image,overlay);
    imageButton.addEventListener('click',()=>playSongAtIndex(songIndex));
    const content = document.createElement('div');
    content.className = 'card-content';
    const title = document.createElement('h3');
    title.textContent = song.title || 'Sin título';
    const meta = document.createElement('div');
    meta.className = 'song-meta';
    for (const value of [song.date || 'Fecha desconocida',song.aiModel || 'Modelo desconocido',song.genre || 'Sin género',typeof song.size === 'number' ? formatFileSize(song.size) : '']) {
      if (!value) continue;
      const span = document.createElement('span'); span.textContent = value; meta.append(span);
    }
    const actions = document.createElement('div');
    actions.className = 'card-actions';
    const download = document.createElement('a');
    download.className = 'download-button';
    download.href = song.file;
    download.download = song.downloadName || song.title || 'cancion.mp3';
    download.textContent = 'Descargar';
    const play = document.createElement('button');
    play.type = 'button'; play.className = 'play-button'; play.textContent = 'Reproducir';
    play.addEventListener('click',()=>playSongAtIndex(songIndex));
    actions.append(download,play);
    content.append(title,meta,actions); card.append(imageButton,content);
    musicGrid.appendChild(card);
  });
}

function refreshInterface({ resetPage = false } = {}) {
  if (resetPage) {
    currentPage = 1;
  }

  updateFilters();
  generateMusicCards();
  initializePlaylist();

  if (!songs.length) {
    loadCurrentSong({autoplay:false});
    return;
  }

  if (currentSongIndex >= songs.length) {
    currentSongIndex = 0;
  }

  shuffleHistory = [];
  resetShuffleBag();
  loadCurrentSong();
}

// Función para cambiar de página
function changePage(direction) {
  if (direction === 'prev' && currentPage > 1) {
    currentPage--;
  } else if (direction === 'next') {
    const filteredSongs = filterSongs(
      document.querySelector('#search-input')?.value || '',
      document.querySelector('#genre-filter')?.value || 'all',
      document.querySelector('#model-filter')?.value || 'all'
    );
    const totalPages = Math.max(1, Math.ceil(filteredSongs.length / songsPerPage));
    if (currentPage < totalPages) {
      currentPage++;
    }
  }
  generateMusicCards();
}

// Funciones del reproductor
function initializePlaylist() {
  if (!playlist) return;
  playlist.replaceChildren();
  if (!songs.length) {
    const empty = document.createElement('p');
    empty.className = 'playlist-empty';
    empty.textContent = 'No hay canciones cargadas todavía';
    playlist.append(empty);
    return;
  }
  songs.forEach((song,index) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'playlist-item';
    const number = document.createElement('span');
    number.className = 'queue-number';
    number.textContent = String(index+1).padStart(2,'0');
    const title = document.createElement('span');
    title.className = 'queue-title';
    title.textContent = song.title || 'Sin título';
    item.append(number,title);
    item.addEventListener('click', () => playSongAtIndex(index));
    playlist.append(item);
  });
  updatePlaylistSelection();
}

function updatePlaylistSelection() {
  document.querySelectorAll('.playlist-item').forEach((item,index) => {
    const active = index === currentSongIndex;
    item.classList.toggle('active',active);
    if (active) item.setAttribute('aria-current','true');
    else item.removeAttribute('aria-current');
  });
}

function updateTrackDetails(song) {
  currentSongElement.textContent = song?.title || 'Selecciona una canción';
  const cover = document.getElementById('playerCover');
  const meta = document.getElementById('playerMeta');
  cover.src = song?.cover || DEFAULT_COVER;
  meta.textContent = song ? [song.aiModel, song.genre].filter(Boolean).join(' · ') || 'Música generada con IA generativa' : 'Música generada con IA generativa';
  if ('mediaSession' in navigator && typeof MediaMetadata === 'function') {
    try {
      navigator.mediaSession.metadata = song ? new MediaMetadata({title:song.title || 'Sin título',artist:'Gaspy · IA generativa',album:'Laboratorio musical',artwork:[{src:new URL(song.cover || DEFAULT_COVER,location.href).href}]}) : null;
    } catch {}
  }
}

function loadCurrentSong({autoplay = isPlaying} = {}) {
  if (!music) return;
  const song = songs[currentSongIndex];
  ++playRequest;
  music.pause();
  playerStatus();
  updateTrackDetails(song);
  if (!song) {
    music.removeAttribute('src'); music.load();
    updatePlayerState(); updatePlaybackTime(); updatePlaylistSelection();
    return;
  }
  music.src = song.file;
  updatePlaylistSelection();
  updatePlayerState(); updatePlaybackTime();
  if (autoplay) startPlayback();
}

async function startPlayback() {
  if (!music || !songs[currentSongIndex]) return;
  const request = ++playRequest;
  try {
    await music.play();
    if (request === playRequest) { playerStatus(); updatePlayerState(); }
  } catch (error) {
    if (request === playRequest && error?.name !== 'AbortError') playerStatus('No se pudo reproducir. Intenta de nuevo.');
    if (request === playRequest) updatePlayerState();
  }
}
function pausePlayback() {
  ++playRequest;
  music?.pause();
  playerStatus();
  updatePlayerState();
}
function toggleMusic() {
  if (!music || !songs[currentSongIndex]) return;
  if (music.paused || music.ended) startPlayback();
  else pausePlayback();
}
function advanceTrack(direction, automatic = false) {
  if (!songs.length || !music) return;
  const autoplay = automatic || !music.paused;
  let next = currentSongIndex + direction;
  if (shuffleEnabled && songs.length > 1) {
    if (direction < 0 && shuffleHistory.length) next = shuffleHistory.pop();
    else if (direction > 0) {
      shuffleHistory.push(currentSongIndex);
      if (shuffleHistory.length > 500) shuffleHistory.shift();
      if (!shuffleRemaining.length) {
        if (automatic && repeatMode === 'off') { updatePlayerState(); return; }
        resetShuffleBag();
      }
      const pick = Math.floor(Math.random()*shuffleRemaining.length);
      next = shuffleRemaining.splice(pick,1)[0];
    }
  }
  if (automatic && repeatMode === 'off' && next >= songs.length) { updatePlayerState(); return; }
  currentSongIndex = (next + songs.length) % songs.length;
  loadCurrentSong({autoplay});
}
function nextSong() { advanceTrack(1); }
function previousSong() {
  if (music && music.currentTime > 3) { music.currentTime = 0; return; }
  advanceTrack(-1);
}
function playSongAtIndex(index) {
  if (!Number.isInteger(index) || index < 0 || index >= songs.length) return;
  if (index === currentSongIndex && music?.getAttribute('src')) { startPlayback(); return; }
  if (shuffleEnabled) shuffleHistory.push(currentSongIndex);
  currentSongIndex = index;
  if (shuffleEnabled) shuffleRemaining = shuffleRemaining.filter(i=>i!==index);
  loadCurrentSong({autoplay:true});
}

async function uploadSongToGitHub({ file, coverFile, title, genre, aiModel, token, commitMessage }) {
  const sanitizedTitle = title || formatTitleFromFileName(file.name) || 'Canción AI';
  const baseSlug = slugify(sanitizedTitle) || 'cancion-ai';
  const uniqueSuffix = Date.now();
  const audioExtension = extractExtension(file.name, 'mp3');
  const baseFileName = `${baseSlug}-${uniqueSuffix}`;
  const audioRepoPath = `${GITHUB_MUSIC_DIR}/${baseFileName}.${audioExtension}`;

  const audioBase64 = await readFileAsBase64(file);
  const audioMessage = commitMessage || `Añadir canción ${sanitizedTitle}`;
  await putGitHubFile(audioRepoPath, audioBase64, token, audioMessage);

  let coverRepoPath = '';
  if (coverFile) {
    const coverExtension = extractExtension(coverFile.name, 'png');
    coverRepoPath = `${GITHUB_COVER_DIR}/${baseFileName}.${coverExtension}`;
    const coverBase64 = await readFileAsBase64(coverFile);
    const coverMessage = commitMessage
      ? `${commitMessage} (portada)`
      : `Añadir portada para ${sanitizedTitle}`;
    await putGitHubFile(coverRepoPath, coverBase64, token, coverMessage);
  }

  const newSongEntry = {
    id: typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `song-${uniqueSuffix}`,
    title: sanitizedTitle,
    file: audioRepoPath,
    cover: coverRepoPath || DEFAULT_COVER,
    date: new Date().toISOString().slice(0, 10),
    size: file.size,
    genre,
    aiModel,
    downloadName: `${baseFileName}.${audioExtension}`
  };

  const metadataRepoPath = `${GITHUB_METADATA_DIR}/${baseFileName}.json`;
  const metadataEntry = { ...newSongEntry, metadataPath: metadataRepoPath };
  const metadataMessage = commitMessage
    ? `${commitMessage} (metadata)`
    : `Añadir metadata para ${sanitizedTitle}`;

  const metadataContent = `${JSON.stringify(metadataEntry, null, 2)}\n`;

  await putGitHubFile(
    metadataRepoPath,
    encodeStringToBase64(metadataContent),
    token,
    metadataMessage
  );

  await updateMetadataIndexFile(metadataEntry, token, commitMessage);

  return {
    repoSong: metadataEntry,
    clientSong: {
      ...metadataEntry,
      file: resolveRepoAsset(audioRepoPath, ''),
      cover: resolveRepoAsset(coverRepoPath, DEFAULT_COVER)
    }
  };
}

function setupUploadForm() {
  const uploadForm = document.getElementById('uploadForm');
  if (!uploadForm) return;

  const fileInput = document.getElementById('songFile');
  const titleInput = document.getElementById('songTitle');
  const genreInput = document.getElementById('songGenre');
  const modelInput = document.getElementById('songModel');
  const coverInput = document.getElementById('coverFile');
  const tokenInput = document.getElementById('githubToken');
  const commitMessageInput = document.getElementById('commitMessage');

  fileInput?.addEventListener('change', () => {
    if (fileInput.files?.length) {
      const [file] = fileInput.files;
      if (file && titleInput && !titleInput.value.trim()) {
        titleInput.value = formatTitleFromFileName(file.name);
      }
    }
  });

  uploadForm.addEventListener('submit', async (event) => {
    event.preventDefault();

    const file = fileInput?.files?.[0];
    if (!file) {
      showUploadStatus('Selecciona un archivo de audio para continuar.', 'error');
      return;
    }

    const githubCheck = isGitHubConfigured();
    if (!githubCheck.valid) {
      showUploadStatus(githubCheck.reason, 'error');
      return;
    }

    const token = tokenInput?.value.trim();
    if (!token) {
      showUploadStatus('Ingresa tu token personal de GitHub para continuar.', 'error');
      return;
    }

    showUploadStatus('Subiendo canción al repositorio... Esto puede tardar unos segundos.');
    setUploadFormEnabled(false);

    try {
      const coverFile = coverInput?.files?.[0];
      const title = titleInput?.value.trim() || formatTitleFromFileName(file.name) || file.name;
      const genre = genreInput?.value.trim() || 'Sin género';
      const aiModel = modelInput?.value.trim() || 'Personal';
      const commitMessage = commitMessageInput?.value.trim() || '';

      const { clientSong, repoSong } = await uploadSongToGitHub({
        file,
        coverFile,
        title,
        genre,
        aiModel,
        token,
        commitMessage
      });

      songs = songs.filter((song) => song.id !== clientSong.id);
      songs.unshift(clientSong);
      currentSongIndex = 0;
      refreshInterface({ resetPage: true });

      showUploadStatus('Canción subida y guardada en GitHub correctamente. ¡Listo!', 'success');
      uploadForm.reset();
      if (tokenInput) {
        tokenInput.value = '';
      }
      console.info('Canción añadida al repositorio:', repoSong);
    } catch (error) {
      console.error('Error al subir la canción al repositorio:', error);
      showUploadStatus(error.message || 'No se pudo subir la canción. Intenta nuevamente.', 'error');
    }
    setUploadFormEnabled(true);
  });
}

// Inicializar la interfaz cuando el documento esté listo
document.addEventListener('DOMContentLoaded', () => {
  console.log('Documento cargado, iniciando carga de canciones...');
  initializePlayerElements();
  initializeDiscordGate();
  setupUploadForm();
  loadSongs();
});
