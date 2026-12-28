/**
 * Clipadsk - Frontend 3.0
 * Herramienta de transcripción para periodistas y comunicadores.
 * Las funciones nuevas de la versión 3 (historial en la PC, trabajos en segundo plano,
 * visualizador, diálogos) están en v3.js; este archivo las usa a través de window.ClipaV3.
 */
document.addEventListener('DOMContentLoaded', () => {

    // ─── FIRST-RUN REDIRECT ──────────────────────────────────────────────────────
    // Si el usuario nunca completó el setup, redirigir antes de cargar nada
    if (!localStorage.getItem('clipadsk_setup_done')) {
        window.location.replace('setup.html');
        return; // Detener el resto del script
    }


    // ─── UI ELEMENTS ────────────────────────────────────────────────────────────
    const videoUrlInput        = document.getElementById('video-url');
    const fetchBtn             = document.getElementById('fetch-info-btn');
    const loadingSpinner       = document.getElementById('loading-spinner');
    const qualityWarning       = document.getElementById('quality-warning');
    const videoInfoCard        = document.getElementById('video-info-card');
    const thumbnailImg         = document.getElementById('video-thumbnail');
    const titleEl              = document.getElementById('video-title');
    const uploaderEl           = document.getElementById('video-uploader');
    const descriptionEl        = document.getElementById('video-description');
    const formatSelect         = document.getElementById('format-select');
    const downloadBtn          = document.getElementById('download-btn');
    const downloadThumbBtn     = document.getElementById('download-thumb-btn');
    const downloadProgress     = document.getElementById('download-progress');
    const progressFill         = document.querySelector('.progress-fill');
    const progressText         = document.getElementById('progress-text');
    const progressPercentage   = document.getElementById('progress-percentage');
    const showTranscriptBtn    = document.getElementById('show-transcript-btn');
    const transcriptSection    = document.getElementById('transcript-section');
    const transcriptContent    = document.getElementById('transcript-content');
    const copyTranscriptBtn    = document.getElementById('copy-transcript-btn');
    const editTranscriptBtn    = document.getElementById('edit-transcript-btn');
    const downloadDocxBtn      = document.getElementById('download-docx-btn');
    const downloadTxtBtn       = document.getElementById('download-txt-btn');
    const downloadSrtBtn       = document.getElementById('download-srt-btn');
    const historySearchInput   = document.getElementById('history-search-input');
    const appSubtitle          = document.getElementById('app-subtitle');
    const tabTitle             = document.getElementById('tab-title');
    const inputIcon            = document.getElementById('input-icon');
    const clearUrlBtn          = document.getElementById('clear-url-btn');
    const statusDot            = document.getElementById('status-dot');
    const statusText           = document.getElementById('status-text');
    const pwaInstallBtn        = document.getElementById('pwa-install-btn');
    const navItems             = document.querySelectorAll('.nav-item');
    
    // GROQ API KEY ELEMENTS
    const groqApiKeyInput      = document.getElementById('groq-api-key-input');
    const saveApiKeyBtn        = document.getElementById('save-api-key-btn');

    // ─── CONFIG ─────────────────────────────────────────────────────────────────
    const isLocal      = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1' || window.location.protocol === 'file:';
    const isSharedPort = window.location.port === '5000' || window.location.port === '10000';
    const API_BASE     = (isLocal && !isSharedPort) ? 'http://127.0.0.1:5000/api' : '/api';

    // UID unico para cada sesion de la pagina (para logs y progreso)
    const uid = Math.random().toString(36).substring(2, 10);
    
    let currentTab             = 'home';
    let currentTranscript      = '';
    let currentSrt             = '';
    let currentMaxResThumbnail = '';
    let currentSegments        = [];
    let isEditing              = false;
    let lastQuotes             = [];   // citas y diálogo mostrados, para incluirlos en el Word
    let lastDialogue           = '';

    // ─── SEGURIDAD: escapeHtml para evitar XSS en datos de usuario ───────────────
    function escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    // ─── LOG VIEWER ─────────────────────────────────────────────────────────────
    /**
     * Actualiza el visor de logs con un texto dado (para mensajes instantáneos).
     */
    function updateLogViewer(text) {
        const viewer = document.getElementById('log-viewer');
        if (viewer) {
            viewer.textContent = text;
            viewer.scrollTop = viewer.scrollHeight;
        }
    }

    /**
     * Carga los logs del servidor para un UID dado y los muestra en el visor.
     */
    async function fetchAndShowLogs(sessionUid) {
        const viewer = document.getElementById('log-viewer');
        if (!viewer || !sessionUid) return;
        try {
            const r = await fetch(`${API_BASE}/logs/${sessionUid}`);
            if (!r.ok) { viewer.textContent = `Error ${r.status} al obtener los logs.`; return; }
            const d = await r.json();
            if (d.logs && d.logs.trim()) {
                viewer.textContent = d.logs;
            } else {
                viewer.textContent = '— Sin logs disponibles para esta sesión. —';
            }
            viewer.scrollTop = viewer.scrollHeight;
        } catch (e) {
            viewer.textContent = `No se pudo obtener los logs: ${e.message}`;
        }
    }

    // Botones del visor de logs
    document.getElementById('log-refresh-btn')?.addEventListener('click', () => {
        if (lastTranscriptUid) {
            fetchAndShowLogs(lastTranscriptUid);
        } else {
            updateLogViewer('— Aún no hay ninguna transcripción en esta sesión. —');
        }
    });

    document.getElementById('log-download-btn')?.addEventListener('click', async () => {
        if (!lastTranscriptUid) { showToast('No hay logs para descargar aún.', 'info'); return; }
        try {
            const r = await fetch(`${API_BASE}/logs/${lastTranscriptUid}`);
            const d = await r.json();
            const blob = new Blob([d.logs || ''], { type: 'text/plain' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `logs_clipadsk_${lastTranscriptUid}.txt`;
            a.click();
            URL.revokeObjectURL(a.href);
        } catch (e) {
            showToast('No se pudo descargar el log.', 'error');
        }
    });

    // AbortController activo para fetches cancelables
    let activeAbortController = null;
    // Flag para evitar doble polling en transcripción
    let isTranscribing = false;
    let activeTranscriptPollInterval = null;
    // Ultimo UID de transcripción para el visor de logs
    let lastTranscriptUid = null;

    // ─── PLATFORM DETECTION ─────────────────────────────────────────────────────
    const PLATFORMS = {
        home:      { hosts: [],                                       icon: 'space_dashboard', label: 'Inicio',  placeholder: '' },
        link:      { hosts: [],                                       icon: 'link',          label: 'Enlace',    placeholder: 'Pegá el enlace (YouTube, Instagram, TikTok, X, Facebook o una web con video)...' },
        youtube:   { hosts: ['youtube.com', 'youtu.be'],             icon: 'subscriptions', label: 'YouTube',   placeholder: 'Pega el enlace de YouTube...' },
        instagram: { hosts: ['instagram.com'],                        icon: 'photo_library', label: 'Instagram', placeholder: 'Pega el enlace del Reel o Video...' },
        tiktok:    { hosts: ['tiktok.com', 'vm.tiktok.com'],          icon: 'movie',         label: 'TikTok',    placeholder: 'Pega el enlace de TikTok...' },
        redes:     { hosts: ['twitter.com', 'x.com', 't.co', 'facebook.com', 'fb.watch', 'fb.com'], icon: 'share', label: 'Redes (X/FB)', placeholder: 'Pega enlace de X o Facebook...' },
        bunny:     { hosts: ['mediadelivery.net', 'b-cdn.net', 'bunnycdn.com'], icon: 'play_circle', label: 'Video Web', placeholder: 'Pega el enlace de la página o del video...' },
        whatsapp:  { hosts: [],                                       icon: 'mic',           label: 'WhatsApp',  placeholder: 'Sube un audio de WhatsApp (.ogg/.mp3)' },
        video:     { hosts: [],                                       icon: 'video_file',    label: 'Video',     placeholder: 'Subí un video local (.mp4/.mov)' },
        history:   { hosts: [],                                       icon: 'history',       label: 'Historial', placeholder: '' },
        config:    { hosts: [],                                       icon: 'settings',      label: 'Configuración', placeholder: '' },
    };

    function detectPlatformFromUrl(url) {
        for (const [key, cfg] of Object.entries(PLATFORMS)) {
            if (cfg.hosts.some(h => url.includes(h))) return key;
        }
        return 'bunny';   // página web con un video embebido
    }

    // ─── HISTORY ─────────────────────────────────────────────────────────────────
    const GROQ_KEY_STORE = 'clipadsk_groq_api_key';

    if (groqApiKeyInput) {
        groqApiKeyInput.value = localStorage.getItem(GROQ_KEY_STORE) || '';
    }
    
    async function testGroqKey() {
        const status = document.getElementById('api-key-status');
        const btn = document.getElementById('test-api-key-btn');
        const key = groqApiKeyInput?.value.trim() || localStorage.getItem(GROQ_KEY_STORE) || '';
        if (btn) btn.disabled = true;
        if (status) { status.className = 'text-xs text-slate-400'; status.textContent = 'Probando con Groq...'; }
        try {
            const r = await fetch(`${API_BASE}/groq/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ groq_api_key: key || undefined }) });
            const data = await r.json();
            if (status) {
                status.className = 'text-xs ' + (data.ok ? 'text-emerald-400' : 'text-red-400');
                status.textContent = data.ok ? '✓ La key funciona: Groq responde y tiene Whisper disponible.' : `✗ ${data.error}`;
            }
            return data.ok;
        } catch (e) {
            if (status) { status.className = 'text-xs text-red-400'; status.textContent = `✗ No se pudo probar: ${e.message}`; }
            return false;
        } finally { if (btn) btn.disabled = false; }
    }
    document.getElementById('test-api-key-btn')?.addEventListener('click', testGroqKey);

    saveApiKeyBtn?.addEventListener('click', () => {
        const key = groqApiKeyInput?.value.trim();
        if (key) {
            localStorage.setItem(GROQ_KEY_STORE, key);
            showToast('API Key guardada correctamente', 'success');
            testGroqKey();
        } else {
            localStorage.removeItem(GROQ_KEY_STORE);
            showToast('API Key eliminada', 'info');
        }
    });

    // ─── CALIDAD DE VIDEO ────────────────────────────────────────────────────────
    const QUALITY_STORE = 'clipadsk_video_quality';
    const QUALITY_NAMES = { compatible: 'Compatible (H.264)', max: 'Máxima calidad (VP9/AV1)' };
    let lastFormats = [];

    function getVideoQuality() {
        try { return localStorage.getItem(QUALITY_STORE) === 'max' ? 'max' : 'compatible'; }
        catch { return 'compatible'; }
    }

    // Arma el menú de resoluciones según el modo: tamaño estimado de lo que se va a bajar
    // y aviso cuando una resolución no existe en H.264 (YouTube no tiene H.264 arriba de 1080p).
    function renderFormatOptions() {
        if (!formatSelect) return;
        const mode = getVideoQuality();
        const previous = formatSelect.value;
        formatSelect.innerHTML = '';
        lastFormats.forEach(f => {
            const opt = document.createElement('option');
            opt.value = f.format_id;
            const isVideoHeight = /^h\d+$/.test(f.format_id || '');
            let bytes = f.filesize;
            let note = '';
            if (isVideoHeight && mode === 'compatible') {
                if (f.compatible) bytes = f.filesize_compatible ?? f.filesize;
                else note = ' · sin H.264, baja en VP9/AV1';
            }
            const size = bytes ? ` (${(bytes / 1048576).toFixed(1)} MB)` : '';
            opt.textContent = `${f.label}${size}${note}`;
            formatSelect.appendChild(opt);
        });
        if (previous && lastFormats.some(f => f.format_id === previous)) formatSelect.value = previous;
        const hint = document.getElementById('quality-mode-hint');
        if (hint) hint.textContent = `Modo: ${QUALITY_NAMES[mode]} · se cambia en Configuración`;
    }

    document.querySelectorAll('input[name="video-quality"]').forEach(radio => {
        radio.checked = radio.value === getVideoQuality();
        radio.addEventListener('change', () => {
            if (!radio.checked) return;
            try { localStorage.setItem(QUALITY_STORE, radio.value); } catch {}
            renderFormatOptions();
            showToast(`Calidad de video: ${QUALITY_NAMES[radio.value]}`, 'success');
        });
    });

    // ─── TOKEN DE ADMINISTRADOR ──────────────────────────────────────────────────
    // Solo hace falta si el servidor tiene ADMIN_TOKEN en .env (uso en red). Se pide una
    // vez cuando el servidor lo exige y queda guardado en este navegador.
    const ADMIN_TOKEN_STORE = 'clipadsk_admin_token';
    async function adminFetch(url, options = {}) {
        const send = () => {
            let token = '';
            try { token = localStorage.getItem(ADMIN_TOKEN_STORE) || ''; } catch {}
            const headers = { ...(options.headers || {}), ...(token ? { 'X-ADMIN-TOKEN': token } : {}) };
            return fetch(url, { ...options, headers });
        };
        let r = await send();
        if (r.status === 403) {
            const detail = (await r.clone().json().catch(() => ({}))).detail || '';
            if (/token de administrador/i.test(detail)) {
                const token = await window.ClipaV3.prompt('Esta operación pide el token de administrador (ADMIN_TOKEN del archivo .env).',
                    { title: 'Token de administrador', input: 'password', okText: 'Continuar' });
                if (token && token.trim()) {
                    try { localStorage.setItem(ADMIN_TOKEN_STORE, token.trim()); } catch {}
                    r = await send();
                    if (r.status === 403) { try { localStorage.removeItem(ADMIN_TOKEN_STORE); } catch {} }
                }
            }
        }
        return r;
    }

    // ─── CLEAR DOWNLOADS ─────────────────────────────────────────────────────────
    const clearDownloadsBtn = document.getElementById('clear-downloads-btn');
    clearDownloadsBtn?.addEventListener('click', async () => {
        if (!await window.ClipaV3.confirm('Se borran los archivos descargados que quedaron en la PC para liberar espacio. Tu historial no se toca.',
            { title: '¿Vaciar descargas?', okText: 'Vaciar', danger: true })) return;
        
        const originalText = clearDownloadsBtn.innerHTML;
        clearDownloadsBtn.innerHTML = '<div class="w-4 h-4 border-2 border-orange-400 border-t-transparent rounded-full animate-spin"></div> Borrando...';
        clearDownloadsBtn.disabled = true;

        try {
            const r = await adminFetch(`${API_BASE}/clear-downloads`, { method: 'DELETE' });
            const data = await r.json();
            if (r.ok) showToast('Descargas borradas correctamente, espacio liberado', 'success');
            else throw new Error(data.detail || 'Error al borrar descargas');
        } catch (err) {
            showToast(err.message, 'error');
        } finally {
            clearDownloadsBtn.innerHTML = originalText;
            clearDownloadsBtn.disabled = false;
        }
    });

    // El historial se guarda en la base de datos de la PC (antes: localStorage del navegador).
    // ClipaV3.history mantiene una copia en memoria para dibujar al instante.
    function getHistory() {
        return window.ClipaV3?.history.list() || [];
    }

    async function saveToHistory(entry) {
        await window.ClipaV3?.history.save(entry);
        if (currentTab === 'history') renderHistory(historySearchInput?.value || '');
        if (currentTab === 'home') renderHome();
    }

    document.addEventListener('clipa:history', () => {
        if (currentTab === 'history' && !(historySearchInput?.value)) renderHistory();
        if (currentTab === 'home') renderHome();
    });

    let historySearchSeq = 0;
    async function renderHistory(filterText = '') {
        const container = document.getElementById('history-list');
        if (!container) return;
        let history = getHistory();
        const seq = ++historySearchSeq;

        if (filterText) {
            try { history = await window.ClipaV3.history.search(filterText); }
            catch (e) { showToast(e.message, 'error'); history = []; }
            if (seq !== historySearchSeq) return;   // llegó otra búsqueda mientras tanto
        }

        if (history.length === 0) {
            container.innerHTML = `
                <div class="text-center py-16 text-slate-500">
                    <span class="material-symbols-outlined text-5xl mb-4 block opacity-30">history</span>
                    <p class="text-sm">${filterText ? 'No se encontraron resultados.' : 'Aún no hay transcripciones guardadas.'}</p>
                    <p class="text-xs mt-1 opacity-60">${filterText ? 'Probá con otros términos.' : 'Se guardan automáticamente al transcribir.'}</p>
                </div>`;
            return;
        }

        container.innerHTML = history.map((item) => {
            const date = new Date(item.date).toLocaleDateString('es-AR', { day:'2-digit', month:'short', year:'numeric' });
            const platformIcon = PLATFORMS[item.platform]?.icon || 'link';
            const safeTitle   = escapeHtml(item.title || item.url);
            const preview     = escapeHtml(item.snippet || item.preview || 'Sin transcripción');
            const id          = Number(item.id);
            const meta        = [itemDuration(item) ? fmtDuration(itemDuration(item)) : '', item.word_count ? `${item.word_count.toLocaleString('es-AR')} palabras` : ''].filter(Boolean).join(' · ');
            return `
            <div class="glass rounded-2xl p-5 space-y-3 fade-in">
                <div class="flex items-start justify-between gap-3">
                    <div class="flex items-center gap-2 min-w-0">
                        <span class="material-symbols-outlined text-primary text-lg flex-shrink-0">${platformIcon}</span>
                        <span class="text-white font-semibold text-sm truncate">${safeTitle}</span>
                    </div>
                    <span class="text-slate-500 text-[10px] flex-shrink-0 font-mono">${date}</span>
                </div>
                ${meta ? `<p class="text-[11px] text-slate-500">${escapeHtml(meta)}</p>` : ''}
                <p class="text-slate-400 text-xs leading-relaxed line-clamp-2">${preview}</p>
                <div class="flex gap-2 flex-wrap">
                    <button onclick="window._hist.load(${id})" class="text-[10px] font-bold uppercase tracking-widest bg-primary/20 text-primary px-3 py-1.5 rounded-full hover:bg-primary/30 transition-all flex items-center gap-1">
                        <span class="material-symbols-outlined text-xs">visibility</span> Ver
                    </button>
                    <button onclick="window._hist.copy(${id})" class="text-[10px] font-bold uppercase tracking-widest bg-accent/20 text-accent px-3 py-1.5 rounded-full hover:bg-accent/30 transition-all flex items-center gap-1">
                        <span class="material-symbols-outlined text-xs">content_copy</span> Copiar
                    </button>
                    <button onclick="window._hist.download(${id})" class="text-[10px] font-bold uppercase tracking-widest bg-white/5 text-slate-300 px-3 py-1.5 rounded-full hover:bg-white/10 transition-all flex items-center gap-1">
                        <span class="material-symbols-outlined text-xs">download</span> .txt
                    </button>
                    ${item.has_srt ? `
                    <button onclick="window._hist.downloadSrt(${id})" class="text-[10px] font-bold uppercase tracking-widest bg-emerald-500/10 text-emerald-300 px-3 py-1.5 rounded-full hover:bg-emerald-500/25 transition-all flex items-center gap-1">
                        <span class="material-symbols-outlined text-xs">subtitles</span> .srt
                    </button>
                    ` : ''}
                    <button onclick="window._hist.remove(${id})" title="Borrar del historial" class="text-[10px] font-bold uppercase tracking-widest bg-red-500/10 text-red-400 px-3 py-1.5 rounded-full hover:bg-red-500/20 transition-all flex items-center gap-1 ml-auto">
                        <span class="material-symbols-outlined text-xs">delete</span>
                    </button>
                </div>
            </div>`;
        }).join('');
    }

    let historySearchTimer = null;
    historySearchInput?.addEventListener('input', () => {
        clearTimeout(historySearchTimer);
        historySearchTimer = setTimeout(() => renderHistory(historySearchInput.value.trim()), 250);
    });

    const fetchHistoryItem = async (id) => {
        try { return await window.ClipaV3.history.get(id); }
        catch (e) { showToast(e.message, 'error'); return null; }
    };
    const isFileItem = (item) => /^(whatsapp|video):/.test(item.url || '');

    window._hist = {
        load: async (id) => {
            const item = await fetchHistoryItem(id);
            if (!item) return;
            switchTab(isFileItem(item) ? (item.platform || 'video') : (item.platform || 'link'));
            if (videoUrlInput && !isFileItem(item)) {
                videoUrlInput.value = item.url;
                clearUrlBtn?.classList.remove('hidden');
            }
            if (titleEl) titleEl.textContent = item.title || 'Transcripción';
            if (uploaderEl) uploaderEl.textContent = item.uploader || '';
            if (descriptionEl) descriptionEl.textContent = '';
            currentTranscript = item.transcript;
            currentSrt = item.srt || '';
            currentSegments = item.segments || [];
            window.ClipaV3.history.currentId = item.id;

            renderTranscript(item.transcript, 'cache', item.srt, item.segments, {
                raw: item.raw_transcript,
                source: isFileItem(item) ? { kind: 'file', name: item.url.split(':').slice(1).join(':') } : { kind: 'url', url: item.url },
            });
            downloadTxtBtn?.classList.remove('hidden');
            if (videoInfoCard && !isFileItem(item)) videoInfoCard.classList.remove('hidden');
            showToast('Transcripción cargada', 'success');
        },
        copy: async (id) => {
            const item = await fetchHistoryItem(id);
            if (item?.transcript) { navigator.clipboard.writeText(item.transcript); showToast('Copiado', 'success'); }
        },
        download: async (id) => {
            const item = await fetchHistoryItem(id);
            if (!item?.transcript) return;
            const blob = new Blob([item.transcript], { type: 'text/plain;charset=utf-8' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `${(item.title || 'transcripcion').substring(0, 40)}.txt`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        },
        downloadSrt: async (id) => {
            const item = await fetchHistoryItem(id);
            if (!item?.srt) return;
            const blob = new Blob([item.srt], { type: 'text/srt;charset=utf-8' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `${(item.title || 'subtitulos').substring(0, 40)}.srt`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        },
        remove: async (id) => {
            const item = getHistory().find(h => h.id === id);
            const ok = await window.ClipaV3.confirm(`¿Borrar «${item?.title || 'esta transcripción'}» del historial?`,
                { title: 'Borrar transcripción', okText: 'Borrar', danger: true });
            if (!ok) return;
            try { await window.ClipaV3.history.remove(id); }
            catch (e) { showToast(e.message, 'error'); return; }
            renderHistory(historySearchInput?.value || '');
        }
    };

    // TAB SWITCHING
    function switchTab(tab) {
        currentTab = tab;
        navItems.forEach(i => { i.classList.remove('active', 'text-primary'); i.classList.add('text-slate-500'); });
        const isLinkTabNav = !['home', 'whatsapp', 'video', 'history', 'config'].includes(tab);
        const activeNav = document.querySelector(`[data-tab="${isLinkTabNav ? 'link' : tab}"]`);
        if (activeNav) { activeNav.classList.add('active', 'text-primary'); activeNav.classList.remove('text-slate-500'); }

        const cfg         = PLATFORMS[tab];
        const mainSection = document.getElementById('main-input-section');
        const waSection   = document.getElementById('whatsapp-section');
        const vidSection  = document.getElementById('video-section');
        const histSection = document.getElementById('history-section');
        const configSection = document.getElementById('config-section');

        const isLinkTab = !['home', 'whatsapp', 'video', 'history', 'config'].includes(tab);
        document.body.dataset.view = tab;
        document.getElementById('home-section')?.classList.toggle('hidden', tab !== 'home');
        document.getElementById('workspace')?.classList.toggle('hidden', tab === 'home');
        document.body.classList.remove('sidebar-open');
        document.getElementById('sidebar-backdrop')?.classList.add('hidden');
        mainSection?.classList.toggle('hidden', !isLinkTab);
        waSection?.classList.toggle('hidden', tab !== 'whatsapp');
        vidSection?.classList.toggle('hidden', tab !== 'video');
        histSection?.classList.toggle('hidden', tab !== 'history');
        configSection?.classList.toggle('hidden', tab !== 'config');

        // Limpiar toda la interfaz al cambiar (o re-clicar) una pestana
        videoInfoCard?.classList.add('hidden');
        transcriptSection?.classList.add('hidden');
        document.getElementById('empty-state-panel')?.classList.remove('hidden');
        showTranscriptBtn?.classList.add('hidden');
        downloadTxtBtn?.classList.add('hidden');
        editTranscriptBtn?.classList.add('hidden');
        downloadDocxBtn?.classList.add('hidden');
        qualityWarning?.classList.add('hidden');
        downloadProgress?.classList.add('hidden');
        clearUrlBtn?.classList.add('hidden');

        // Limpiar secciones de upload (WA y Video)
        document.getElementById('wa-result')?.classList.add('hidden');
        document.getElementById('vid-result')?.classList.add('hidden');
        document.getElementById('vid-progress')?.classList.add('hidden');

        // Herramientas periodisticas y chat
        const toolsWrapper = document.getElementById('journalist-tools-wrapper');
        if (toolsWrapper) { toolsWrapper.innerHTML = ''; toolsWrapper.classList.add('hidden'); }
        document.getElementById('ai-chat-section')?.classList.add('hidden');
        const chatHistory = document.getElementById('chat-history');
        if (chatHistory) chatHistory.innerHTML = '';
        const chatInput = document.getElementById('chat-input');
        if (chatInput) chatInput.value = '';

        // Eliminar el panel de recorte inline para que se recree en la próxima transcripción
        document.getElementById('inline-clip-tool')?.remove();
        document.getElementById('v3-estimate')?.remove();
        document.dispatchEvent(new CustomEvent('clipa:tab', { detail: { tab } }));
        if (window.ClipaV3) window.ClipaV3.history.currentId = null;

        // Estado interno
        currentTranscript = '';
        currentSrt = '';
        currentMaxResThumbnail = '';
        downloadSrtBtn?.classList.add('hidden');
        isEditing = false;
        if (editTranscriptBtn) {
            editTranscriptBtn.innerHTML = '<span class="material-symbols-outlined text-sm">edit</span> EDITAR';
            editTranscriptBtn.className = "hidden bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 px-4 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-2";
        }

        if (cfg) {
            const TITLES = {
                home:     ['Inicio', 'Tu mesa de trabajo para desgrabar y analizar.'],
                history:  ['Historial', 'Transcripciones guardadas en esta PC. Buscá por título o por lo que se dijo.'],
                link:     ['Pegar enlace', 'YouTube, Instagram, TikTok, X, Facebook o una web con video: se detecta solo.'],
                config:   ['Configuración', 'API Key, mantenimiento y diagnóstico.'],
                whatsapp: ['Audio / WhatsApp', 'Subí una nota de voz o grabación y transcribila con IA.'],
                video:    ['Video propio', 'Subí una entrevista o conferencia grabada.'],
            };
            const [t, sub] = TITLES[tab] || [cfg.label, `Pegá un enlace de ${cfg.label} para descargar, transcribir y analizar.`];
            if (tabTitle)    tabTitle.textContent    = t;
            if (appSubtitle) appSubtitle.textContent = sub;
            if (inputIcon)   inputIcon.textContent   = cfg.icon;
            if (videoUrlInput && tab !== 'history' && tab !== 'config') videoUrlInput.placeholder = cfg.placeholder;
        }

        if (tab === 'history') {
            if (historySearchInput) historySearchInput.value = '';
            renderHistory();
        }
        if (tab === 'home') renderHome();
        if (videoUrlInput) videoUrlInput.value = '';
    }


    navItems.forEach(item => {
        item.addEventListener('click', () => {
            if (item.classList.contains('cursor-not-allowed')) return;
            switchTab(item.dataset.tab);
        });
    });



    // ─── SERVER STATUS ───────────────────────────────────────────────────────────
    const updateStatusUI = (status) => {
        statusDot.className = 'w-2 h-2 rounded-full';
        statusText.className = 'text-xs font-medium';
        if (status === 'online') {
            statusDot.classList.add('bg-emerald-500', 'shadow-[0_0_8px_rgba(16,185,129,0.5)]');
            statusText.classList.add('text-emerald-500');
            statusText.textContent = 'Conectado';
        } else if (status === 'issues') {
            statusDot.classList.add('bg-amber-500', 'animate-pulse');
            statusText.classList.add('text-amber-500');
            statusText.textContent = 'Revisar cookies';
        } else {
            statusDot.classList.add('bg-slate-600');
            statusText.classList.add('text-slate-500');
            statusText.textContent = 'Sin conexión';
        }
    };
    // /health es instantáneo; /health/cookies hace una prueba real contra YouTube
    // (lenta), así que solo se corre una vez al abrir la app.
    let cookieIssues = false;
    const checkServerStatus = async () => {
        try {
            const r = await fetch(`${API_BASE}/health`);
            updateStatusUI(r.ok ? (cookieIssues ? 'issues' : 'online') : 'offline');
        } catch { updateStatusUI('offline'); }
    };
    const checkCookies = async () => {
        try {
            const r = await fetch(`${API_BASE}/health/cookies`);
            if (r.ok) { const d = await r.json(); cookieIssues = d.status !== 'ok'; checkServerStatus(); }
        } catch { /* el estado general lo informa checkServerStatus */ }
    };
    setTimeout(checkServerStatus, 500);
    setTimeout(checkCookies, 2500);
    setInterval(checkServerStatus, 60000);

    // ─── CLEAR INPUT ─────────────────────────────────────────────────────────────
    videoUrlInput?.addEventListener('input', () => {
        clearUrlBtn?.classList.toggle('hidden', videoUrlInput.value.trim().length === 0);
    });
    clearUrlBtn?.addEventListener('click', () => {
        videoUrlInput.value = '';
        clearUrlBtn.classList.add('hidden');
        videoUrlInput.focus();
        videoInfoCard?.classList.add('hidden');
    });

    // ─── PWA INSTALL ─────────────────────────────────────────────────────────────
    let deferredPrompt;
    window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; pwaInstallBtn?.classList.remove('hidden'); });
    pwaInstallBtn?.addEventListener('click', async () => {
        if (!deferredPrompt) return;
        deferredPrompt.prompt();
        const { outcome } = await deferredPrompt.userChoice;
        if (outcome === 'accepted') pwaInstallBtn.classList.add('hidden');
        deferredPrompt = null;
    });
    window.addEventListener('appinstalled', () => { pwaInstallBtn?.classList.add('hidden'); deferredPrompt = null; });

    // ─── INICIO (DASHBOARD) ──────────────────────────────────────────────────────
    function fmtDuration(totalSec) {
        if (!totalSec) return '—';
        const h = Math.floor(totalSec / 3600), m = Math.round((totalSec % 3600) / 60);
        return h ? `${h} h ${m} min` : `${m} min`;
    }
    function itemDuration(item) {
        if (item.duration) return Number(item.duration) || 0;
        const segs = item.segments || [];
        return segs.length ? Number(segs[segs.length - 1].end) || 0 : 0;
    }

    function renderHome() {
        const history = getHistory();
        const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
        const totalSec = history.reduce((acc, it) => acc + itemDuration(it), 0);
        const words = history.reduce((acc, it) => acc + (it.word_count || (it.transcript ? it.transcript.split(/\s+/).filter(Boolean).length : 0)), 0);
        const setText = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
        setText('m-total', history.length);
        setText('m-week', history.filter(it => new Date(it.date).getTime() >= weekAgo).length);
        setText('m-hours', totalSec >= 3600 ? `${(totalSec / 3600).toFixed(1)} h` : `${Math.round(totalSec / 60)} min`);
        setText('m-words', words >= 1000 ? `${(words / 1000).toFixed(words >= 10000 ? 0 : 1)}k` : words);

        const hour = new Date().getHours();
        setText('home-greeting', hour < 12 ? 'Buen día' : hour < 20 ? 'Buenas tardes' : 'Buenas noches');

        // Últimas transcripciones
        const recent = document.getElementById('home-recent-list');
        if (recent) {
            recent.innerHTML = history.length ? history.slice(0, 6).map(item => {
                const p = PLATFORMS[item.platform] || { icon: 'link', label: 'Web' };
                const date = new Date(item.date).toLocaleDateString('es-AR', { day: '2-digit', month: 'short' });
                return `<div class="recent-row">
                    <span class="r-title" title="${escapeHtml(item.title || item.url)}">${escapeHtml(item.title || item.url)}</span>
                    <span class="r-dim flex items-center gap-1.5"><span class="material-symbols-outlined text-base">${p.icon}</span>${escapeHtml(p.label)}</span>
                    <span class="r-dim">${fmtDuration(itemDuration(item))}</span>
                    <span class="r-dim">${date}</span>
                    <button class="r-open" data-open-history="${Number(item.id)}">Abrir</button>
                </div>`;
            }).join('') : `<div class="recent-empty">Todavía no hay transcripciones. Pegá un enlace o subí un audio para empezar.</div>`;
        }

        // Por fuente
        const sources = document.getElementById('home-sources');
        if (sources) {
            const counts = {};
            history.forEach(it => { const k = it.platform || 'otros'; counts[k] = (counts[k] || 0) + 1; });
            const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
            const max = entries.length ? entries[0][1] : 1;
            sources.innerHTML = entries.length ? entries.map(([k, n]) => {
                const p = PLATFORMS[k] || { icon: 'link', label: 'Otros' };
                return `<div class="source-row">
                    <span class="material-symbols-outlined">${p.icon}</span>
                    <span class="source-name">${escapeHtml(p.label)}</span>
                    <div class="source-bar"><div style="width:${Math.max(6, Math.round(n / max * 100))}%"></div></div>
                    <span class="source-count">${n}</span>
                </div>`;
            }).join('') : `<p class="text-sm text-slate-400">Sin datos todavía.</p>`;
        }

        renderSystemStatus();
    }

    async function renderSystemStatus() {
        const list = document.getElementById('home-system');
        if (!list) return;
        const row = (ok, label, detail) => `<li class="sys-row">
            <span class="sys-dot" style="background:${ok === null ? '#94a3b8' : ok ? '#10b981' : '#f59e0b'}"></span>
            <span>${label}</span><span class="sys-detail">${detail}</span></li>`;
        const hasKey = !!localStorage.getItem(GROQ_KEY_STORE);
        try {
            const r = await fetch(`${API_BASE}/health`);
            const h = await r.json();
            list.innerHTML = [
                row(true, 'Servidor', 'Conectado'),
                row(hasKey || h.groq_server_key, 'Groq (IA)', hasKey ? 'Key propia' : h.groq_server_key ? 'Key del servidor' : 'Falta configurar'),
                row(h.ffmpeg, 'FFmpeg', h.ffmpeg ? 'Instalado' : 'No encontrado'),
                row(h.whisper_local ? true : null, 'Whisper local', h.whisper_local ? 'Disponible' : 'Opcional'),
                row(null, 'Motor yt-dlp', escapeHtml(h.yt_dlp || '?')),
            ].join('');
        } catch {
            list.innerHTML = row(false, 'Servidor', 'Sin conexión');
        }
    }

    document.addEventListener('click', (e) => {
        const open = e.target.closest('[data-open-history]');
        if (open) { window._hist.load(Number(open.dataset.openHistory)); return; }
        const go = e.target.closest('[data-goto]');
        if (go) switchTab(go.dataset.goto);
    });

    const homeUrlInput = document.getElementById('home-url-input');
    const startFromHome = () => {
        const url = homeUrlInput?.value.trim();
        if (!url) { homeUrlInput?.focus(); showToast('Pegá un enlace primero', 'error'); return; }
        switchTab(detectPlatformFromUrl(url));
        if (videoUrlInput) { videoUrlInput.value = url; clearUrlBtn?.classList.remove('hidden'); }
        homeUrlInput.value = '';
        fetchBtn?.click();
    };
    document.getElementById('home-url-btn')?.addEventListener('click', startFromHome);
    homeUrlInput?.addEventListener('keydown', e => { if (e.key === 'Enter') startFromHome(); });
    document.getElementById('home-try-btn')?.addEventListener('click', () => homeUrlInput?.focus());

    // Búsqueda global (barra superior) → Historial filtrado
    const globalSearch = document.getElementById('global-search-input');
    globalSearch?.addEventListener('keydown', e => {
        if (e.key !== 'Enter') return;
        const q = globalSearch.value.trim();
        switchTab('history');
        if (historySearchInput) historySearchInput.value = q;
        renderHistory(q);
        globalSearch.value = '';
    });

    document.getElementById('history-clear-btn')?.addEventListener('click', async () => {
        if (!getHistory().length) return;
        const ok = await window.ClipaV3.confirm('Se borran todas las transcripciones guardadas en esta PC. No se puede deshacer.',
            { title: '¿Borrar todo el historial?', okText: 'Borrar todo', danger: true });
        if (!ok) return;
        try { await window.ClipaV3.history.clear(); } catch (e) { showToast(e.message, 'error'); return; }
        renderHistory();
        showToast('Historial borrado', 'success');
    });

    // Tema claro / oscuro
    document.getElementById('theme-toggle-btn')?.addEventListener('click', () => {
        const dark = document.documentElement.classList.toggle('dark');
        try { localStorage.setItem('clipadsk_theme', dark ? 'dark' : 'light'); } catch {}
    });

    // Menú lateral en pantallas chicas
    const toggleSidebar = (open) => {
        document.body.classList.toggle('sidebar-open', open);
        document.getElementById('sidebar-backdrop')?.classList.toggle('hidden', !open);
    };
    document.getElementById('sidebar-open-btn')?.addEventListener('click', () => toggleSidebar(true));
    document.getElementById('sidebar-close-btn')?.addEventListener('click', () => toggleSidebar(false));
    document.getElementById('sidebar-backdrop')?.addEventListener('click', () => toggleSidebar(false));

    document.getElementById('copy-install-cmd-btn')?.addEventListener('click', () => {
        const cmd = document.getElementById('install-cmd')?.textContent.trim();
        if (cmd) { navigator.clipboard.writeText(cmd); showToast('Comando copiado. Pegalo en PowerShell en la otra PC.', 'success'); }
    });

    switchTab('home');

    // ─── SHARE TARGET ────────────────────────────────────────────────────────────
    (() => {
        const params = new URLSearchParams(window.location.search);
        const shared = params.get('url') || params.get('text') || params.get('title') || '';
        const match  = shared.match(/(https?:\/\/[^\s]+)/);
        if (match) {
            const cleanUrl = match[0];
            switchTab(detectPlatformFromUrl(cleanUrl));
            if (videoUrlInput) { videoUrlInput.value = cleanUrl; clearUrlBtn?.classList.remove('hidden'); }
            if (localStorage.getItem('app_logged_in') === 'true') setTimeout(() => fetchBtn?.click(), 700);
        }
    })();

    // ─── FETCH VIDEO INFO ────────────────────────────────────────────────────────
    fetchBtn?.addEventListener('click', async () => {
        const url = videoUrlInput?.value.trim();
        if (!url) { showToast('Pega una URL valida primero', 'error'); return; }

        videoInfoCard?.classList.add('hidden');
        qualityWarning?.classList.add('hidden');
        loadingSpinner?.classList.remove('hidden');
        transcriptSection?.classList.add('hidden');
        document.getElementById('empty-state-panel')?.classList.remove('hidden');
        showTranscriptBtn?.classList.add('hidden');
        downloadTxtBtn?.classList.add('hidden');
        downloadSrtBtn?.classList.add('hidden');
        currentSrt = '';
        
        const chatInputBox = document.getElementById('chat-input');
        if (chatInputBox) chatInputBox.value = '';
        
        const chatResponseBox = document.getElementById('chat-response');
        if (chatResponseBox) {
            chatResponseBox.innerHTML = '';
            chatResponseBox.classList.add('hidden');
        }
        
        document.querySelectorAll('[id$="-ai-output"]').forEach(el => {
            el.innerHTML = '';
            el.classList.add('hidden');
        });

        const detected = detectPlatformFromUrl(url);
        if (detected !== currentTab && detected !== 'youtube') switchTab(detected);

        try {
            const r = await fetch(`${API_BASE}/video-info`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url })
            });
            if (!r.ok) { const e = await r.json().catch(() => ({})); throw new Error(e.detail || e.error || 'Error en el servidor'); }
            const data = await r.json();
            if (data.error) throw new Error(data.error.replace(/\u001b\[[0-9;]*m/g, ''));
            if (!data.formats?.length) throw new Error('No se encontraron formatos para este video.');

            if (data.thumbnail) {
                let t = data.thumbnail;
                if (t.startsWith('/api/')) t = window.location.origin + t;
                thumbnailImg.src = t; thumbnailImg.style.display = '';
            } else { thumbnailImg.style.display = 'none'; }

            titleEl.textContent    = data.title;
            uploaderEl.textContent = data.uploader;
            descriptionEl.textContent = data.description;
            currentMaxResThumbnail = data.max_res_thumbnail;

            const durationEl = document.getElementById('video-duration');
            if (durationEl && data.duration) {
                const m = Math.floor(data.duration / 60), s = data.duration % 60;
                durationEl.textContent = `${m}:${s.toString().padStart(2, '0')}`;
            }

            lastFormats = data.formats || [];
            renderFormatOptions();

            if (!data.has_ffmpeg) qualityWarning?.classList.remove('hidden');
            
            if (data.can_transcribe === false) {
                showTranscriptBtn?.classList.add('hidden');
            } else {
                showTranscriptBtn?.classList.remove('hidden');
            }

            videoInfoCard?.classList.remove('hidden');
            videoInfoCard?.classList.add('fade-in');
            lastVideoInfo = { ...data, url, platform: detectPlatformFromUrl(url) };
            document.dispatchEvent(new CustomEvent('clipa:videoinfo', { detail: lastVideoInfo }));

        } catch (err) { showToast(`Error: ${err.message}`, 'error'); }
        finally { loadingSpinner?.classList.add('hidden'); }
    });

    // ─── DOWNLOAD ────────────────────────────────────────────────────────────────
    downloadBtn?.addEventListener('click', async () => {
        const url = videoUrlInput?.value.trim();
        const formatId = formatSelect?.value;
        const startTime = document.getElementById('clip-start')?.value.trim();
        const endTime = document.getElementById('clip-end')?.value.trim();

        downloadBtn.disabled = true;
        downloadProgress?.classList.remove('hidden');

        const downloadUid = Math.random().toString(36).substring(2, 15);
        const downloadInterval = setInterval(async () => {
            try {
                const r = await fetch(`${API_BASE}/progress/${downloadUid}`);
                if (r.ok) {
                    const data = await r.json();
                    updateProgress(data.progress || 0, data.text || 'Procesando en el servidor...');
                }
            } catch (e) {}
        }, 800);

        try {
            const bodyData = { url, format_id: formatId, uid: downloadUid, quality: getVideoQuality() };
            if (startTime) bodyData.start_time = startTime;
            if (endTime) bodyData.end_time = endTime;

            const r = await fetch(`${API_BASE}/download`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(bodyData) });
            if (!r.ok) { const e = await r.json(); throw new Error(e.detail || 'Error en descarga'); }
            clearInterval(downloadInterval);
            updateProgress(95, 'Preparando archivo...');
            const blob = await r.blob();
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            
            let filename = `${titleEl.textContent.substring(0, 40).trim() || 'video'}`;
            
            const selectedText = formatSelect?.options[formatSelect?.selectedIndex]?.text || '';
            const qualityMatch = selectedText.split(' ')[0];
            if (qualityMatch && qualityMatch !== 'Mejor') {
                filename += `_${qualityMatch}`;
            }
            
            if (startTime) filename += `_desde_${startTime.replace(/:/g, '-')}`;
            
            // Intentar leer el nombre del archivo desde el header Content-Disposition del servidor
            const disposition = r.headers.get('Content-Disposition') || '';
            const cdMatch = disposition.match(/filename\*?=(?:utf-8'')?([^;\n]+)/i);
            if (cdMatch) {
                // Usar el nombre de archivo que mandó el servidor (ya tiene la extensión correcta)
                const serverFilename = decodeURIComponent(cdMatch[1].replace(/["']/g, '').trim());
                // Extraer solo la extensión del servidor
                const serverExt = serverFilename.split('.').pop();
                a.download = formatId === 'carousel_images' ? serverFilename : `${filename}.${serverExt}`;
            } else {
                // Fallback: determinar extensión por formato seleccionado
                const isMP3 = formatId === 'mp3' || selectedText.toLowerCase().includes('mp3');
                a.download = `${filename}.${isMP3 ? 'mp3' : 'mp4'}`;
            }
            
            document.body.appendChild(a); a.click();
            URL.revokeObjectURL(a.href); a.remove();
            updateProgress(100, 'Descarga completada!');
            const missing = window.ClipaV3?.missingNotice(r);
            if (missing) showToast(missing, 'error', 10000);
            setTimeout(() => downloadProgress?.classList.add('hidden'), 4000);
        } catch (err) {
            clearInterval(downloadInterval);
            showToast(`Error: ${err.message}`, 'error');
            downloadProgress?.classList.add('hidden');
        } finally { 
            clearInterval(downloadInterval);
            downloadBtn.disabled = false; 
        }
    });

    // ─── TRANSCRIPT FROM URL ─────────────────────────────────────────────────────
    let selectedTargetLang = 'es';
    let lastVideoInfo = null;
    const langBtns = document.querySelectorAll('.lang-btn');
    langBtns.forEach(btn => {
        btn.addEventListener('click', (e) => {
            langBtns.forEach(b => {
                b.classList.remove('active', 'border-primary/40', 'bg-primary/10', 'text-primary');
                b.classList.add('border-white/10', 'bg-white/5', 'text-slate-400');
            });
            const target = e.currentTarget;
            target.classList.add('active', 'border-primary/40', 'bg-primary/10', 'text-primary');
            target.classList.remove('border-white/10', 'bg-white/5', 'text-slate-400');
            selectedTargetLang = target.dataset.lang;
        });
    });

    window.downloadErrorLog = async (sessionUid) => {
        try {
            const r = await fetch(`${API_BASE}/logs/${sessionUid}`);
            const d = await r.json();
            const blob = new Blob([d.logs], { type: 'text/plain' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `reporte_error_${sessionUid}.txt`;
            a.click();
        } catch (e) {
            console.error(e);
            showToast('No se pudo descargar el reporte.', 'error');
        }
    };


    showTranscriptBtn?.addEventListener('click', async () => {
        // Evitar doble ejecución simultánea
        if (isTranscribing) return;
        isTranscribing = true;

        // Cancelar poll anterior si existe
        if (activeTranscriptPollInterval) {
            clearInterval(activeTranscriptPollInterval);
            activeTranscriptPollInterval = null;
        }
        // Cancelar fetch anterior si existe
        if (activeAbortController) activeAbortController.abort();
        activeAbortController = new AbortController();
        const transcriptAbort = activeAbortController;

        const url = videoUrlInput?.value.trim();
        transcriptSection?.classList.remove('hidden');
        transcriptSection?.classList.add('fade-in');
        document.getElementById('empty-state-panel')?.classList.add('hidden');
        transcriptContent.innerHTML = `
            <div class="space-y-3">
                <div class="flex items-center gap-3 text-slate-400">
                    <div class="w-5 h-5 border-2 border-slate-700 border-t-accent rounded-full animate-spin flex-shrink-0"></div>
                    <p id="transcript-progress-text" class="text-sm animate-pulse">Iniciando proceso...</p>
                    <span id="transcript-progress-pct" class="text-xs text-accent font-mono ml-auto">0%</span>
                </div>
                <div class="w-full bg-slate-800 rounded-full h-1.5 overflow-hidden">
                    <div id="transcript-progress-bar" class="h-full bg-gradient-to-r from-accent to-primary rounded-full transition-all duration-500" style="width:0%"></div>
                </div>
            </div>`;
        showTranscriptBtn.disabled = true;

        const transcriptUid = Math.random().toString(36).substring(2, 15);
        lastTranscriptUid = transcriptUid;
        // Actualizar el visor de logs con estado "en proceso"
        updateLogViewer(`[${new Date().toLocaleTimeString()}] Iniciando transcripción... (UID: ${transcriptUid})`);
        document.getElementById('log-live-badge')?.classList.remove('hidden');
        activeTranscriptPollInterval = setInterval(async () => {
            try {
                const r = await fetch(`${API_BASE}/progress/${transcriptUid}`);
                if (r.ok) {
                    const data = await r.json();
                    const textEl = document.getElementById('transcript-progress-text');
                    const pctEl  = document.getElementById('transcript-progress-pct');
                    const barEl  = document.getElementById('transcript-progress-bar');
                    if (textEl && data.text) textEl.textContent = data.text;
                    if (pctEl) pctEl.textContent = `${data.progress || 0}%`;
                    if (barEl) barEl.style.width = `${data.progress || 0}%`;
                }
            } catch (e) {}
        }, 800);

        try {
            // Se crea un trabajo en el servidor: si se cierra la pestaña, sigue y queda en el Historial.
            let data;
            try {
                const info = (lastVideoInfo && lastVideoInfo.url === url) ? lastVideoInfo : {};
                const job = await window.ClipaV3.jobs.create({
                    url, lang: selectedTargetLang, title: (titleEl?.textContent || '').trim() || undefined,
                    uploader: info.uploader, duration: info.duration });
                clearInterval(activeTranscriptPollInterval);
                activeTranscriptPollInterval = null;
                data = await window.ClipaV3.jobs.waitFor(job.id, {
                    signal: transcriptAbort.signal,
                    onProgress: (pct, text) => {
                        const textEl = document.getElementById('transcript-progress-text');
                        const pctEl  = document.getElementById('transcript-progress-pct');
                        const barEl  = document.getElementById('transcript-progress-bar');
                        if (textEl && text) textEl.textContent = text;
                        if (pctEl) pctEl.textContent = `${pct}%`;
                        if (barEl) barEl.style.width = `${pct}%`;
                    },
                });
                lastTranscriptUid = job.id;
            } catch (jobErr) {
                if (jobErr.name === 'AbortError') throw jobErr;
                data = { error: jobErr.message, technical: jobErr.technical };
            }

            clearInterval(activeTranscriptPollInterval);
            activeTranscriptPollInterval = null;

            const serverError = data.error || data.detail;
            if (serverError) {
                    const errorMsg = escapeHtml(String(serverError).replace(/\u001b\[[0-9;]*m/g, ''));
                    const technical = data.technical ? `<details class="text-[11px] text-slate-500"><summary class="cursor-pointer">Detalle técnico</summary><p class="mt-1 font-mono break-all">${escapeHtml(data.technical)}</p></details>` : '';

                    transcriptContent.innerHTML = `
                        <div class="bg-red-500/10 p-6 rounded-2xl border border-red-500/20 text-red-400 text-sm space-y-4">
                            <div class="flex items-center gap-2">
                                <span class="material-symbols-outlined">error</span>
                                <p class="font-bold">No se pudo transcribir</p>
                            </div>
                            <p class="opacity-90 leading-relaxed">${errorMsg}</p>
                            ${technical}
                            <div class="pt-2 flex gap-2 flex-wrap">
                                <button onclick="document.getElementById('show-transcript-btn')?.click()" class="bg-white/5 hover:bg-white/10 border border-white/10 px-4 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2">
                                    <span class="material-symbols-outlined text-sm">refresh</span> Reintentar
                                </button>
                                <button onclick="downloadErrorLog('${escapeHtml(lastTranscriptUid || transcriptUid)}')" class="bg-white/5 hover:bg-white/10 border border-white/10 px-4 py-2.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2">
                                    <span class="material-symbols-outlined text-sm">bug_report</span> Descargar reporte
                                </button>
                            </div>
                        </div>`;
                    return;
            }

            currentTranscript = data.transcript;
            if (window.ClipaV3) window.ClipaV3.history.currentId = data.history_id || null;
            renderTranscript(data.transcript, data.method, data.srt, data.segments,
                { raw: data.raw_transcript, source: { kind: 'url', url } });
            showWarnings(data.warnings);
            downloadTxtBtn?.classList.remove('hidden');
            window.ClipaV3?.history.load();   // el servidor ya la guardó en el historial

        } catch (err) {
            clearInterval(activeTranscriptPollInterval);
            activeTranscriptPollInterval = null;
            if (err.name === 'AbortError') return; // cancelado intencionalmente

            // ── Recuperación automática para videos largos ───────────────────────
            // Si la conexión se cortó (Failed to fetch / NetworkError), el servidor
            // puede haber terminado igual. Intentamos recuperar el resultado por UID.
            const isNetworkError = err.name === 'TypeError' || err.message?.includes('fetch') || err.message?.includes('network') || err.message?.includes('Network');
            if (isNetworkError && transcriptUid) {
                transcriptContent.innerHTML = `
                    <div class="bg-amber-500/10 p-5 rounded-2xl border border-amber-500/20 space-y-3">
                        <div class="flex items-center gap-2 text-amber-400">
                            <div class="w-4 h-4 border-2 border-amber-700 border-t-amber-400 rounded-full animate-spin flex-shrink-0"></div>
                            <p class="font-bold text-sm">La conexión se interrumpió — verificando si el servidor terminó...</p>
                        </div>
                        <p class="text-amber-400/70 text-xs">El video puede ser muy largo. Comprobando el resultado en el servidor...</p>
                    </div>`;

                // Hacer polling a /api/result/{uid} hasta 3 minutos
                let retries = 0;
                const maxRetries = 36; // 36 × 5s = 3 min
                const recoveryInterval = setInterval(async () => {
                    retries++;
                    try {
                        const rec = await fetch(`${API_BASE}/result/${transcriptUid}`);
                        if (rec.ok) {
                            const recData = await rec.json();
                            clearInterval(recoveryInterval);
                            if (recData.transcript) {
                                currentTranscript = recData.transcript;
                                renderTranscript(recData.transcript, recData.method, recData.srt, recData.segments,
                                    { raw: recData.raw_transcript, source: { kind: 'url', url } });
                                downloadTxtBtn?.classList.remove('hidden');
                                saveToHistory({ url, platform: detectPlatformFromUrl(url), title: titleEl.textContent || url, transcript: recData.transcript, raw_transcript: recData.raw_transcript, srt: recData.srt, segments: recData.segments, lang: selectedTargetLang, method: recData.method });
                                showToast('¡Transcripción recuperada del servidor!', 'success');
                                return;
                            }
                        }
                    } catch (_) { /* sigue intentando */ }

                    if (retries >= maxRetries) {
                        clearInterval(recoveryInterval);
                        // Mostramos error final con botón de reintento manual
                        const errDetail = escapeHtml(err.message || 'Error de red');
                        transcriptContent.innerHTML = `
                            <div class="bg-red-500/10 p-5 rounded-2xl border border-red-500/20 space-y-3">
                                <div class="flex items-center gap-2 text-red-400">
                                    <span class="material-symbols-outlined">wifi_off</span>
                                    <p class="font-bold text-sm">No se pudo obtener la transcripción</p>
                                </div>
                                <p class="text-red-400/80 text-xs leading-relaxed">La conexión se cortó y el servidor no devolvió un resultado en 3 minutos. Esto puede pasar con videos muy largos.</p>
                                <p class="text-slate-600 text-xs">${errDetail}</p>
                                <div class="pt-1 flex gap-2 flex-wrap">
                                    <button onclick="showTranscriptBtn?.click()" class="bg-primary/20 hover:bg-primary/30 border border-primary/30 text-primary px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2">
                                        <span class="material-symbols-outlined text-sm">refresh</span> Reintentar
                                    </button>
                                    <button onclick="downloadErrorLog('${escapeHtml(transcriptUid)}')" class="bg-white/5 hover:bg-white/10 border border-white/10 px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2">
                                        <span class="material-symbols-outlined text-sm">bug_report</span> Descargar Reporte
                                    </button>
                                    <button onclick="document.querySelector('[data-tab=config]')?.click()" class="bg-white/5 hover:bg-white/10 border border-white/10 px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2">
                                        <span class="material-symbols-outlined text-sm">terminal</span> Ver Logs
                                    </button>
                                </div>
                            </div>`;
                        fetchAndShowLogs(transcriptUid);
                    }
                }, 5000);
                return; // El finally se encargará del cleanup
            }
            // ── Fin recuperación ─────────────────────────────────────────────────

            const errDetail = escapeHtml(err.message || 'Error desconocido');
            transcriptContent.innerHTML = `
                <div class="bg-red-500/10 p-5 rounded-2xl border border-red-500/20 space-y-3">
                    <div class="flex items-center gap-2 text-red-400">
                        <span class="material-symbols-outlined">wifi_off</span>
                        <p class="font-bold text-sm">Error al conectar con el servidor</p>
                    </div>
                    <p class="text-red-400/80 text-xs leading-relaxed">${errDetail}</p>
                    <div class="pt-1 flex gap-2 flex-wrap">
                        <button onclick="downloadErrorLog('${escapeHtml(transcriptUid)}')" class="bg-white/5 hover:bg-white/10 border border-white/10 px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2">
                            <span class="material-symbols-outlined text-sm">bug_report</span> Descargar Reporte
                        </button>
                        <button onclick="document.querySelector('[data-tab=config]')?.click()" class="bg-white/5 hover:bg-white/10 border border-white/10 px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2">
                            <span class="material-symbols-outlined text-sm">terminal</span> Ver Logs
                        </button>
                    </div>
                </div>`;
            // Mostrar los logs en el visor
            fetchAndShowLogs(transcriptUid);
        } finally { 
            clearInterval(activeTranscriptPollInterval);
            activeTranscriptPollInterval = null;
            isTranscribing = false;
            showTranscriptBtn.disabled = false;
            document.getElementById('log-live-badge')?.classList.add('hidden');
            // Cargar logs finales en el visor
            if (lastTranscriptUid) fetchAndShowLogs(lastTranscriptUid);
        }
    });

    downloadSrtBtn?.addEventListener('click', () => {
        if (!currentSrt) return;
        const title = (titleEl?.textContent || 'Subtitulos').trim().substring(0, 60);
        const safeTitle = title.replace(/[/\\?%*:|"<>]/g, '-');
        const blob = new Blob([currentSrt], { type: 'text/srt;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `${safeTitle}.srt`;
        a.click();
        URL.revokeObjectURL(a.href);
    });

    function formatTimestamp(sec) {
        const m = Math.floor(sec / 60);
        const s = Math.floor(sec % 60);
        return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    }

    function formatHHMMSS(sec) {
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        const s = Math.floor(sec % 60);
        const mm = m.toString().padStart(2, '0');
        const ss = s.toString().padStart(2, '0');
        if (h > 0) {
            return `${h.toString().padStart(2, '0')}:${mm}:${ss}`;
        }
        return `${mm}:${ss}`;
    }

    function deduplicateSegments(segs) {
        if (!segs || segs.length === 0) return [];
        const result = [];
        let prevText = "";
        for (const seg of segs) {
            const cleanText = seg.text.trim();
            if (!cleanText) continue;
            // Only skip if the segment is an EXACT duplicate of the previous one
            if (prevText && cleanText === prevText) continue;
            // Skip only if it's a very short substring already contained in the previous (rolling subs artifact)
            if (prevText && cleanText.length < 25 && prevText.includes(cleanText)) continue;
            result.push(seg);
            prevText = cleanText;
        }
        return result;
    }

    function getParagraphTimestamps(paragraphs, segments) {
        if (!segments || segments.length === 0) return [];
        const result = [];
        let segmentIdx = 0;
        for (let p of paragraphs) {
            const pText = p.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
            if (!pText) {
                result.push(null);
                continue;
            }
            let bestSeg = segments[segmentIdx];
            let bestIdx = segmentIdx;
            for (let i = segmentIdx; i < Math.min(segmentIdx + 15, segments.length); i++) {
                const segText = (segments[i].text || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
                if (segText && pText.includes(segText)) {
                    bestSeg = segments[i];
                    bestIdx = i;
                    break;
                }
            }
            result.push(bestSeg ? bestSeg.start : null);
            segmentIdx = Math.max(segmentIdx, bestIdx);
        }
        return result;
    }

    function formatCleanTextWithTimestamps(text, segments) {
        if (!text) return '';
        if (!segments || segments.length === 0) return formatAIResponse(splitParagraphs(text).join('\n\n'));
        const paragraphs = splitParagraphs(text);
        const starts = getParagraphTimestamps(paragraphs, segments);
        let html = '';
        for (let i = 0; i < paragraphs.length; i++) {
            const p = paragraphs[i].trim();
            if (!p) continue;
            let formattedP = p
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/\*\*(.*?)\*\*/g, '<strong class="text-white font-bold">$1</strong>')
                .replace(/\*(.*?)\*/g, '<em>$1</em>')
                .replace(/^[•\-]\s+(.+)$/gm, '<li class="ml-4 list-disc">$1</li>');
            const startTime = starts[i];
            if (startTime !== null && startTime !== undefined) {
                const timeLabel = formatTimestamp(startTime);
                const chip = `<span class="time-chip select-none" data-time="${timeLabel}" style="cursor:pointer; background:rgba(99,102,241,0.15); color:#818cf8; padding:2px 6px; border-radius:6px; font-weight:bold; font-size:11px; margin-right:8px; font-family:monospace;" title="Click para copiar timestamp">[${timeLabel}]</span>`;
                html += `<p class="mb-4 flex items-start gap-1">${chip}<span>${formattedP}</span></p>`;
            } else {
                html += `<p class="mb-4">${formattedP}</p>`;
            }
        }
        return html;
    }

    function renderTranscript(text, method, srt = '', segments = [], extra = {}) {
        lastQuotes = [];
        lastDialogue = '';
        currentSrt = srt || '';
        currentSegments = segments || [];
        if (currentSrt) {
            downloadSrtBtn?.classList.remove('hidden');
        } else {
            downloadSrtBtn?.classList.add('hidden');
        }
        const methodLabels = { 
            subtitles: 'Subtítulos directos', 
            groq_whisper_v3: 'IA Whisper v3 (Groq)', 
            groq_whisper_v3_file: 'IA Whisper v3 - Archivo', 
            local_whisper: 'IA Whisper Local', 
            groq_vision_ocr: 'Texto de imágenes (OCR)',
            cache: 'Guardada' 
        };
        
        // 1. Inyectar herramientas ARRIBA (antes del texto)
        const toolsContainer = document.getElementById('journalist-tools-wrapper');
        if (toolsContainer) {
            toolsContainer.innerHTML = buildJournalistToolsHtml('vc');
            toolsContainer.classList.remove('hidden');
        }

        // 2. Mostrar la sección de transcripción si está oculta
        transcriptSection?.classList.remove('hidden');
        document.getElementById('empty-state-panel')?.classList.add('hidden');

        editTranscriptBtn?.classList.remove('hidden');
        document.getElementById('replace-transcript-btn')?.classList.remove('hidden');
        downloadDocxBtn?.classList.remove('hidden');

        // 3. Crear cabecera con etiqueta de método y selectores de vista
        const methodLabel = methodLabels[method] || method;
        const showSelector = currentSegments && currentSegments.length > 0;
        
        transcriptContent.innerHTML = `
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4 border-b border-white/5 pb-4 shrink-0">
                <div class="flex items-center gap-2 text-[10px] font-bold text-slate-500 uppercase tracking-widest bg-white/5 py-1.5 px-3 rounded-full w-fit">
                    <span class="material-symbols-outlined text-xs">auto_awesome</span>
                    ${methodLabel}
                </div>
                ${showSelector ? `
                <div class="flex bg-slate-950/60 p-1 rounded-xl border border-white/5 w-fit">
                    <button id="view-mode-clean" class="px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 bg-primary text-onaccent">
                        <span class="material-symbols-outlined text-sm">notes</span> Texto Limpio
                    </button>
                    <button id="view-mode-interactive" class="px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 text-slate-400 hover:text-slate-200">
                        <span class="material-symbols-outlined text-sm">content_cut</span> Recortar por Texto
                    </button>
                </div>
                ` : ''}
            </div>
            <div id="transcript-text-container" class="text-slate-300 text-sm leading-relaxed">
                ${formatCleanTextWithTimestamps(text, currentSegments)}
            </div>`;

        // Añadir manejadores de evento para el selector de vistas
        if (showSelector) {
            const btnClean = document.getElementById('view-mode-clean');
            const btnInteractive = document.getElementById('view-mode-interactive');
            const textContainer = document.getElementById('transcript-text-container');

            // Inject inline clip tool inside transcript section (visible when in interactive mode)
            renderInlineClipTool();
            
            btnClean?.addEventListener('click', () => {
                btnClean.className = "px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 bg-primary text-onaccent";
                btnInteractive.className = "px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 text-slate-400 hover:text-slate-200";
                textContainer.innerHTML = formatCleanTextWithTimestamps(text, currentSegments);
                document.getElementById('inline-clip-tool')?.classList.add('hidden');
            });
            
            btnInteractive?.addEventListener('click', () => {
                btnInteractive.className = "px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 bg-primary text-onaccent";
                btnClean.className = "px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 text-slate-400 hover:text-slate-200";
                
                // Deduplicar segmentos antes de renderizar
                const cleanSegs = deduplicateSegments(currentSegments);
                textContainer.innerHTML = `<div class="segment-list">${cleanSegs.map(seg => {
                    const timeLabel = formatTimestamp(seg.start);
                    const timeEnd   = formatTimestamp(seg.end);
                    return `<div class="interactive-segment" data-start="${seg.start}" data-end="${seg.end}" title="Click: fijar inicio/fin del recorte">
                        <span class="interactive-segment-time">${timeLabel}</span>
                        <span class="interactive-segment-text">${escapeHtml(seg.text)}</span>
                    </div>`;
                }).join('')}</div>`;

                // Show inline clip tool
                document.getElementById('inline-clip-tool')?.classList.remove('hidden');
            });
        }

        // 4. Mostrar sección de chat
        document.getElementById('ai-chat-section')?.classList.remove('hidden');
        // Limpiar historial de chat al cargar nueva transcripción
        const chatHistory = document.getElementById('chat-history');
        if (chatHistory) chatHistory.innerHTML = '';

        // 5. Visualizador y "texto original" (v3.js)
        document.dispatchEvent(new CustomEvent('clipa:transcript', { detail: {
            text, method, segments: currentSegments, raw: extra.raw || '', source: extra.source || null } }));
    }

    /** Injects (or updates) the inline clip tool inside the transcript section */
    function renderInlineClipTool() {
        if (document.getElementById('inline-clip-tool')) return; // already exists
        const clipHtml = `
        <div id="inline-clip-tool" class="hidden mt-3 p-4 rounded-2xl border border-primary/20 bg-primary/5 space-y-3 shrink-0">
            <div class="flex items-center gap-2 text-[10px] font-bold text-primary uppercase tracking-widest">
                <span class="material-symbols-outlined text-sm">content_cut</span>
                Selector de Recorte — haz clic en una frase para fijar los tiempos
            </div>
            <div class="grid grid-cols-2 gap-3">
                <div class="relative">
                    <span class="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 text-[11px] font-bold">Desde:</span>
                    <input type="text" id="inline-clip-start" placeholder="00:00" autocomplete="off"
                        class="w-full bg-slate-900/60 border border-white/10 rounded-xl py-2.5 pl-14 pr-3 text-sm text-slate-200 focus:ring-2 focus:ring-primary outline-none font-mono">
                </div>
                <div class="relative">
                    <span class="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 text-[11px] font-bold">Hasta:</span>
                    <input type="text" id="inline-clip-end" placeholder="00:00" autocomplete="off"
                        class="w-full bg-slate-900/60 border border-white/10 rounded-xl py-2.5 pl-14 pr-3 text-sm text-slate-200 focus:ring-2 focus:ring-primary outline-none font-mono">
                </div>
            </div>
            <div class="flex gap-2">
                <button id="inline-clip-apply-btn" class="flex-1 bg-primary hover:bg-primary/80 text-onaccent font-bold py-2.5 rounded-xl text-sm flex items-center justify-center gap-2 transition-all active:scale-95">
                    <span class="material-symbols-outlined text-base">content_cut</span> Aplicar al descargador
                </button>
                <button id="inline-clip-clear-btn" class="bg-white/5 hover:bg-white/10 border border-white/10 text-slate-400 font-bold py-2.5 px-4 rounded-xl text-sm transition-all">
                    Limpiar
                </button>
            </div>
        </div>`;
        // Inject after the transcript-content div, before the ai-chat-section
        const aiChatSection = document.getElementById('ai-chat-section');
        if (aiChatSection) {
            aiChatSection.insertAdjacentHTML('beforebegin', clipHtml);
        } else {
            transcriptSection?.insertAdjacentHTML('beforeend', clipHtml);
        }

        // Wire buttons
        document.getElementById('inline-clip-apply-btn')?.addEventListener('click', () => {
            const startVal = document.getElementById('inline-clip-start')?.value.trim();
            const endVal = document.getElementById('inline-clip-end')?.value.trim();
            const clipStart = document.getElementById('clip-start');
            const clipEnd = document.getElementById('clip-end');
            if (clipStart && startVal) clipStart.value = startVal;
            if (clipEnd && endVal) clipEnd.value = endVal;
            if (startVal || endVal) {
                showToast(`Recorte fijado: ${startVal || '—'} → ${endVal || '—'}`, 'success');
            } else {
                showToast('Primero hacé clic en segmentos para fijar tiempos', 'info');
            }
        });
        document.getElementById('inline-clip-clear-btn')?.addEventListener('click', () => {
            const si = document.getElementById('inline-clip-start');
            const ei = document.getElementById('inline-clip-end');
            if (si) si.value = '';
            if (ei) ei.value = '';
            const clipStart = document.getElementById('clip-start');
            const clipEnd = document.getElementById('clip-end');
            if (clipStart) clipStart.value = '';
            if (clipEnd) clipEnd.value = '';
            showToast('Recorte limpiado', 'info');
        });
    }

    // Segment actions menu listener
    transcriptContent?.addEventListener('click', (e) => {
        const segmentEl = e.target.closest('.interactive-segment');
        if (!segmentEl) return;
        
        const start = parseFloat(segmentEl.dataset.start);
        const end = parseFloat(segmentEl.dataset.end);
        
        // Remove existing menus
        document.querySelectorAll('.segment-actions-menu').forEach(el => el.remove());
        
        // Create menu
        const menu = document.createElement('div');
        menu.className = 'segment-actions-menu';
        
        const startBtn = document.createElement('button');
        startBtn.innerHTML = '<span class="material-symbols-outlined text-[14px]">play_arrow</span> Iniciar corte';
        startBtn.onclick = () => {
            const formattedStart = formatHHMMSS(start);
            // Fill old clip input (YouTube tab)
            const startInput = document.getElementById('clip-start');
            if (startInput) { startInput.value = formattedStart; startInput.dispatchEvent(new Event('input')); }
            // Fill inline clip input (Transcript panel)
            const inlineStartInput = document.getElementById('inline-clip-start');
            if (inlineStartInput) inlineStartInput.value = formattedStart;
            // Visual highlight on this segment
            document.querySelectorAll('.interactive-segment.selected-start').forEach(el => el.classList.remove('selected-start'));
            segmentEl.classList.add('selected-start');
            menu.remove();
            showToast('Inicio fijado: ' + formattedStart, 'success');
        };
        
        const endBtn = document.createElement('button');
        endBtn.innerHTML = '<span class="material-symbols-outlined text-[14px]">stop</span> Finalizar corte';
        endBtn.onclick = () => {
            const formattedEnd = formatHHMMSS(end);
            // Fill old clip input (YouTube tab)
            const endInput = document.getElementById('clip-end');
            if (endInput) { endInput.value = formattedEnd; endInput.dispatchEvent(new Event('input')); }
            // Fill inline clip input (Transcript panel)
            const inlineEndInput = document.getElementById('inline-clip-end');
            if (inlineEndInput) inlineEndInput.value = formattedEnd;
            // Visual highlight on this segment
            document.querySelectorAll('.interactive-segment.selected-end').forEach(el => el.classList.remove('selected-end'));
            segmentEl.classList.add('selected-end');
            menu.remove();
            showToast('Fin fijado: ' + formattedEnd, 'success');
        };
        
        const copyBtn = document.createElement('button');
        copyBtn.innerHTML = '<span class="material-symbols-outlined text-[14px]">content_copy</span> Copiar frase';
        copyBtn.onclick = () => {
            // Get the text from the dedicated text span, not the whole element (which includes the timestamp)
            const textSpan = segmentEl.querySelector('.interactive-segment-text');
            const cleanText = textSpan ? textSpan.textContent.trim() : segmentEl.textContent.replace(/^\d{1,2}:\d{2}\s*/, '').trim();
            navigator.clipboard.writeText(cleanText);
            menu.remove();
            showToast('Frase copiada', 'success');
        };
        
        menu.appendChild(startBtn);
        menu.appendChild(endBtn);
        menu.appendChild(copyBtn);
        
        // Position menu near the segment element
        document.body.appendChild(menu);
        const rect = segmentEl.getBoundingClientRect();
        menu.style.left = `${rect.left + window.scrollX}px`;
        menu.style.top = `${rect.bottom + window.scrollY + 5}px`;
        
        // Close menu when clicking outside
        setTimeout(() => {
            const closeMenu = (event) => {
                if (!menu.contains(event.target)) {
                    menu.remove();
                    document.removeEventListener('click', closeMenu);
                }
            };
            document.addEventListener('click', closeMenu);
        }, 100);
    });

    // ─── WHATSAPP FILE UPLOAD ────────────────────────────────────────────────────
    const waFileInput = document.getElementById('wa-file-input');
    const waDropZone  = document.getElementById('wa-dropzone');
    const waResult    = document.getElementById('wa-result');

    document.getElementById('wa-upload-btn')?.addEventListener('click', () => waFileInput?.click());
    waFileInput?.addEventListener('change', () => { if (waFileInput.files[0]) processAudioFile(waFileInput.files[0]); });

    waDropZone?.addEventListener('dragover', e => { e.preventDefault(); waDropZone.classList.add('border-primary', 'scale-[1.01]'); });
    waDropZone?.addEventListener('dragleave', () => waDropZone.classList.remove('border-primary', 'scale-[1.01]'));
    waDropZone?.addEventListener('drop', e => {
        e.preventDefault(); waDropZone.classList.remove('border-primary', 'scale-[1.01]');
        const file = e.dataTransfer.files[0]; if (file) processAudioFile(file);
    });

    async function processAudioFile(file) {
        const ALLOWED = ['.ogg','.opus','.mp3','.m4a','.wav','.mp4','.aac','.webm','.weba'];
        const ext = '.' + file.name.split('.').pop().toLowerCase();
        if (!ALLOWED.includes(ext)) { showToast(`Formato no soportado: ${ext}`, 'error'); return; }

        transcriptSection?.classList.remove('hidden');
        transcriptSection?.classList.add('fade-in');
        document.getElementById('empty-state-panel')?.classList.add('hidden');
        transcriptContent.innerHTML = `
            <div class="space-y-3">
                <div class="flex items-center gap-3 text-slate-400">
                    <div class="w-5 h-5 border-2 border-slate-700 border-t-accent rounded-full animate-spin flex-shrink-0"></div>
                    <p id="transcript-progress-text" class="text-sm animate-pulse">Enviando audio al servidor...</p>
                    <span id="transcript-progress-pct" class="text-xs text-accent font-mono ml-auto">0%</span>
                </div>
                <div class="w-full bg-slate-800 rounded-full h-1.5 overflow-hidden">
                    <div id="transcript-progress-bar" class="h-full bg-gradient-to-r from-accent to-primary rounded-full transition-all duration-500" style="width:0%"></div>
                </div>
            </div>`;

        const transcriptUid = Math.random().toString(36).substring(2, 15);
        const formData = new FormData();
        formData.append('file', file);
        formData.append('target_lang', selectedTargetLang);
        formData.append('uid', transcriptUid);
        formData.append('groq_api_key', localStorage.getItem(GROQ_KEY_STORE) || '');

        let localPollInterval = setInterval(async () => {
            try {
                const r = await fetch(`${API_BASE}/progress/${transcriptUid}`);
                if (r.ok) {
                    const data = await r.json();
                    const textEl = document.getElementById('transcript-progress-text');
                    const pctEl  = document.getElementById('transcript-progress-pct');
                    const barEl  = document.getElementById('transcript-progress-bar');
                    if (textEl && data.text) textEl.textContent = data.text;
                    if (pctEl) pctEl.textContent = `${data.progress || 0}%`;
                    if (barEl) barEl.style.width = `${data.progress || 0}%`;
                }
            } catch (e) {}
        }, 800);

        try {
            const r    = await fetch(`${API_BASE}/transcript-file`, { method: 'POST', body: formData });
            const data = await r.json();
            
            clearInterval(localPollInterval);
            if (!r.ok) throw new Error(data.detail || 'Error en la transcripcion');

            currentTranscript = data.transcript;
            currentSrt = data.srt || '';
            
            // Usar la columna derecha (como YouTube)
            renderTranscript(data.transcript, data.method || 'groq_whisper_v3_file', data.srt, data.segments,
                { raw: data.raw_transcript, source: { kind: 'file', file, name: file.name } });
            showWarnings(data.warnings);
            downloadTxtBtn?.classList.remove('hidden');
            if (titleEl) titleEl.textContent = file.name;
            if (uploaderEl) uploaderEl.textContent = '';

            saveToHistory({ url: `whatsapp:${file.name}`, platform: 'whatsapp', file_key: data.file_key, title: file.name, transcript: data.transcript, raw_transcript: data.raw_transcript, srt: data.srt, segments: data.segments, method: data.method, lang: selectedTargetLang });

        } catch (err) {
            clearInterval(localPollInterval);
            showToast(`Error: ${err.message}`, 'error');
            transcriptContent.innerHTML = `<p class="text-red-400 text-sm">Error al procesar: ${escapeHtml(err.message)}</p>`;
        }
    }

    // ─── VIDEO LOCAL UPLOAD ──────────────────────────────────────────────────────
    const vidFileInput = document.getElementById('vid-file-input');
    const vidDropZone  = document.getElementById('vid-dropzone');
    const vidResult    = document.getElementById('vid-result');
    const vidProgress  = document.getElementById('vid-progress');
    const vidProgBar   = document.getElementById('vid-progress-bar');
    const vidProgText  = document.getElementById('vid-progress-text');

    document.getElementById('vid-upload-btn')?.addEventListener('click', () => vidFileInput?.click());
    vidFileInput?.addEventListener('change', () => { if (vidFileInput.files[0]) processVideoFile(vidFileInput.files[0]); });

    vidDropZone?.addEventListener('dragover', e => { e.preventDefault(); vidDropZone.classList.add('border-emerald-400', 'scale-[1.01]'); });
    vidDropZone?.addEventListener('dragleave', () => vidDropZone.classList.remove('border-emerald-400', 'scale-[1.01]'));
    vidDropZone?.addEventListener('drop', e => {
        e.preventDefault(); vidDropZone.classList.remove('border-emerald-400', 'scale-[1.01]');
        const file = e.dataTransfer.files[0]; if (file) processVideoFile(file);
    });

    async function processVideoFile(file) {
        const ALLOWED = ['.mp4', '.mov', '.avi', '.mkv', '.webm'];
        const ext = '.' + file.name.split('.').pop().toLowerCase();
        if (!ALLOWED.includes(ext)) { showToast(`Formato de video no soportado: ${ext}`, 'error'); return; }

        transcriptSection?.classList.remove('hidden');
        transcriptSection?.classList.add('fade-in');
        document.getElementById('empty-state-panel')?.classList.add('hidden');
        transcriptContent.innerHTML = `
            <div class="space-y-3">
                <div class="flex items-center gap-3 text-slate-400">
                    <div class="w-5 h-5 border-2 border-slate-700 border-t-accent rounded-full animate-spin flex-shrink-0"></div>
                    <p id="transcript-progress-text" class="text-sm animate-pulse">Enviando video al servidor...</p>
                    <span id="transcript-progress-pct" class="text-xs text-accent font-mono ml-auto">0%</span>
                </div>
                <div class="w-full bg-slate-800 rounded-full h-1.5 overflow-hidden">
                    <div id="transcript-progress-bar" class="h-full bg-gradient-to-r from-accent to-primary rounded-full transition-all duration-500" style="width:0%"></div>
                </div>
            </div>`;

        const transcriptUid = Math.random().toString(36).substring(2, 15);
        const formData = new FormData();
        formData.append('file', file);
        formData.append('target_lang', selectedTargetLang);
        formData.append('uid', transcriptUid);
        formData.append('groq_api_key', localStorage.getItem(GROQ_KEY_STORE) || '');
        formData.append('is_local_video', 'true');

        let serverPollInterval = null;

        try {
            const xhr = new XMLHttpRequest();
            xhr.open('POST', `${API_BASE}/transcript-file`, true);

            xhr.upload.onprogress = (e) => {
                if (e.lengthComputable) {
                    const pct = Math.round((e.loaded / e.total) * 100);
                    const barEl = document.getElementById('transcript-progress-bar');
                    const textEl = document.getElementById('transcript-progress-text');
                    const pctEl = document.getElementById('transcript-progress-pct');
                    
                    if (barEl) barEl.style.width = `${pct * 0.2}%`; // upload takes first 20%
                    if (pctEl) pctEl.textContent = `${Math.round(pct * 0.2)}%`;
                    if (textEl) {
                        if (pct < 100) textEl.textContent = `Enviando video al servidor: ${pct}%`;
                        else textEl.textContent = 'Procesando en el servidor...';
                    }
                }
            };

            xhr.onloadstart = () => {
                serverPollInterval = setInterval(async () => {
                    try {
                        const r = await fetch(`${API_BASE}/progress/${transcriptUid}`);
                        if (r.ok) {
                            const data = await r.json();
                            const textEl = document.getElementById('transcript-progress-text');
                            const pctEl  = document.getElementById('transcript-progress-pct');
                            const barEl  = document.getElementById('transcript-progress-bar');
                            const serverProgress = data.progress || 0;
                            const visualProgress = 20 + Math.round(serverProgress * 0.8);
                            
                            if (textEl && data.text) textEl.textContent = data.text;
                            if (pctEl) pctEl.textContent = `${visualProgress}%`;
                            if (barEl) barEl.style.width = `${visualProgress}%`;
                        }
                    } catch (e) {}
                }, 800);
            };

            const response = await new Promise((resolve, reject) => {
                xhr.onload = () => {
                    clearInterval(serverPollInterval);
                    if (xhr.status >= 200 && xhr.status < 300) resolve(JSON.parse(xhr.responseText));
                    else reject(new Error(xhr.responseText || 'Error en servidor'));
                };
                xhr.onerror = () => {
                    clearInterval(serverPollInterval);
                    reject(new Error('Fallo de red'));
                };
                xhr.send(formData);
            });

            currentTranscript = response.transcript;
            currentSrt = response.srt || '';

            renderTranscript(response.transcript, response.method || 'groq_whisper_v3_file', response.srt, response.segments,
                { raw: response.raw_transcript, source: { kind: 'file', file, name: file.name } });
            showWarnings(response.warnings);
            downloadTxtBtn?.classList.remove('hidden');
            if (titleEl) titleEl.textContent = file.name;
            if (uploaderEl) uploaderEl.textContent = '';

            saveToHistory({ url: `video:${file.name}`, platform: 'video', file_key: response.file_key, title: file.name, transcript: response.transcript, raw_transcript: response.raw_transcript, srt: response.srt, segments: response.segments, method: response.method, lang: selectedTargetLang });

        } catch (err) {
            clearInterval(serverPollInterval);
            showToast(`Error: ${err.message}`, 'error');
            transcriptContent.innerHTML = `<p class="text-red-400 text-sm">Error al procesar el video: ${escapeHtml(err.message)}</p>`;
        }
    }

    window._vid = {
        copy:     ()      => { if (currentTranscript) { navigator.clipboard.writeText(currentTranscript); showToast('Copiado', 'success'); } },
        download: (name) => {
            if (!currentTranscript) return;
            const a = document.createElement('a');
            a.href = URL.createObjectURL(new Blob([currentTranscript], { type: 'text/plain' }));
            a.download = name.replace(/\.[^.]+$/, '') + '_transcripcion.txt';
            a.click();
        }
    };

    // ─── JOURNALIST TOOLS ────────────────────────────────────────────────────────
    function buildJournalistToolsHtml(prefix) {
        return `
        <div id="${prefix}-tools-container">
            <div class="flex items-center gap-2 mb-4">
                <span class="bg-primary/20 text-primary p-1.5 rounded-lg flex items-center"><span class="material-symbols-outlined text-sm">newspaper</span></span>
                <h5 class="font-bold text-white text-sm">Herramientas periodísticas</h5>
                <span class="ml-auto text-[10px] font-bold text-slate-600 uppercase tracking-widest">IA</span>
            </div>
            <div class="grid grid-cols-3 sm:grid-cols-6 gap-2 mb-4">
                <button data-tool="summary" data-prefix="${prefix}" class="j-tool-btn group bg-primary/10 hover:bg-primary/25 border border-primary/20 hover:border-primary/40 py-3.5 px-3 rounded-xl text-slate-200 text-sm font-bold flex flex-col items-center gap-1.5 transition-all active:scale-95">
                    <span class="material-symbols-outlined text-xl text-primary group-hover:scale-110 transition-transform">summarize</span>
                    <span>Resumen</span>
                </button>
                <button data-tool="quotes" data-prefix="${prefix}" class="j-tool-btn group bg-accent/10 hover:bg-accent/20 border border-accent/20 hover:border-accent/40 py-3.5 px-3 rounded-xl text-slate-200 text-sm font-bold flex flex-col items-center gap-1.5 transition-all active:scale-95">
                    <span class="material-symbols-outlined text-xl text-accent group-hover:scale-110 transition-transform">format_quote</span>
                    <span>Citas</span>
                </button>
                <button data-tool="data" data-prefix="${prefix}" class="j-tool-btn group bg-orange-500/10 hover:bg-orange-500/20 border border-orange-500/20 hover:border-orange-500/40 py-3.5 px-3 rounded-xl text-slate-200 text-sm font-bold flex flex-col items-center gap-1.5 transition-all active:scale-95">
                    <span class="material-symbols-outlined text-xl text-orange-400 group-hover:scale-110 transition-transform">data_object</span>
                    <span>Datos duros</span>
                </button>
                <button data-tool="angle" data-prefix="${prefix}" class="j-tool-btn group bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/20 hover:border-emerald-500/40 py-3.5 px-3 rounded-xl text-slate-200 text-sm font-bold flex flex-col items-center gap-1.5 transition-all active:scale-95">
                    <span class="material-symbols-outlined text-xl text-emerald-400 group-hover:scale-110 transition-transform">lightbulb</span>
                    <span>Ángulos</span>
                </button>
                <button data-tool="diarization" data-prefix="${prefix}" class="j-tool-btn group bg-purple-500/10 hover:bg-purple-500/20 border border-purple-500/20 hover:border-purple-500/40 py-3.5 px-3 rounded-xl text-slate-200 text-sm font-bold flex flex-col items-center gap-1.5 transition-all active:scale-95">
                    <span class="material-symbols-outlined text-xl text-purple-400 group-hover:scale-110 transition-transform">group</span>
                    <span>Hablantes</span>
                </button>
                <button data-tool="copy" data-prefix="${prefix}" title="Analiza el texto que acompaña la publicación" class="j-tool-btn group bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/20 hover:border-sky-500/40 py-3.5 px-3 rounded-xl text-slate-200 text-sm font-bold flex flex-col items-center gap-1.5 transition-all active:scale-95">
                    <span class="material-symbols-outlined text-xl text-sky-400 group-hover:scale-110 transition-transform">edit_note</span>
                    <span>Copy</span>
                </button>
            </div>
            <div id="${prefix}-ai-output" class="hidden mt-2 bg-black/30 rounded-2xl p-5 border border-white/5 fade-in"></div>
        </div>`;
    }

    // Event delegation para botones de herramientas periodísticas (inyectados dinámicamente)
    document.body.addEventListener('click', async (e) => {
        const btn = e.target.closest('.j-tool-btn');
        if (!btn) return;

        const mode   = btn.dataset.tool;
        const prefix = btn.dataset.prefix;
        if (!mode || !prefix) return;

        const postCopy = (lastVideoInfo?.copy || String(lastVideoInfo?.description || '').replace(/\.\.\.$/, '').replace(/^Sin descripción$/, '')).trim();
        if (mode === 'copy') {
            if (postCopy.length < 10) { showToast('Esta publicación no tiene copy (texto) para analizar', 'error'); return; }
        } else if (!currentTranscript || currentTranscript.length < 50) {
            showToast('Primero transcribí un audio o video', 'error'); return;
        }

        const outputEl = document.getElementById(`${prefix}-ai-output`);
        if (!outputEl) return;

        // ── Citas: endpoint especial con tiempos ──────────────────────────────
        if (mode === 'quotes') {
            await runQuotesWithTimes(outputEl, prefix);
            return;
        }

        // ── Resto de herramientas: flujo genérico ─────────────────────────────
        const cfg = {
            summary : { label: 'Resumen ejecutivo',  icon: 'summarize',    color: 'text-primary' },
            data    : { label: 'Datos duros',        icon: 'data_object',  color: 'text-orange-400' },
            angle   : { label: 'Ángulos de nota',    icon: 'lightbulb',    color: 'text-emerald-400' },
            diarization: { label: 'Identificación de hablantes', icon: 'group', color: 'text-purple-400' },
            copy    : { label: 'Análisis del copy',  icon: 'edit_note',    color: 'text-sky-400' },
        }[mode];
        if (!cfg) return;

        outputEl.classList.remove('hidden');
        outputEl.innerHTML = `
            <div class="flex items-center gap-2 mb-3">
                <span class="material-symbols-outlined text-base ${cfg.color}">${cfg.icon}</span>
                <span class="font-bold text-white text-sm">${cfg.label}</span>
                <div class="ml-auto w-4 h-4 border-2 border-slate-700 border-t-accent rounded-full animate-spin"></div>
            </div>
            <p class="text-slate-500 text-xs animate-pulse">Analizando con IA...</p>`;

        try {
            const reqBody = { transcript: currentTranscript || '', mode, groq_api_key: localStorage.getItem(GROQ_KEY_STORE) || undefined };
            if (mode === 'copy') reqBody.copy = postCopy;
            const r    = await fetch(`${API_BASE}/analyze`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(reqBody) });
            const data = await r.json();
            if (!r.ok) throw new Error(data.detail || 'Error en el analisis');

            outputEl.innerHTML = `
                <div class="flex items-center justify-between mb-3">
                    <div class="flex items-center gap-2">
                        <span class="material-symbols-outlined text-base ${cfg.color}">${cfg.icon}</span>
                        <span class="font-bold text-white text-sm">${cfg.label}</span>
                    </div>
                    <button onclick="navigator.clipboard.writeText(this.closest('[id]').querySelector('.ai-result-text')?.textContent||''); this.textContent='Copiado'" class="text-[10px] font-bold uppercase tracking-widest bg-white/5 text-slate-400 px-2 py-1 rounded-full hover:bg-white/10 transition-all">
                        Copiar
                    </button>
                </div>
                ${mode === 'diarization' ? `<p class="v3-approx"><span class="material-symbols-outlined">warning</span> Los hablantes son aproximados: la IA los deduce del texto, no de las voces. Verificá con el audio antes de atribuir una frase.</p>` : ''}
                <div class="ai-result-text text-slate-300 text-sm leading-relaxed">${formatAIResponse(data.result)}</div>
                ${data.parts > 1 ? `<p class="mt-3 text-[10px] text-slate-500 italic">Transcripción larga: se analizó completa en ${Number(data.parts)} partes.</p>` : ''}`;
            if (mode === 'diarization') { lastDialogue = data.result || ''; setupSpeakerRename(outputEl, data.result); }

        } catch (err) {
            renderAnalyzeError(outputEl, err);
        }
    });

    /** Hablantes: botones para ponerle el nombre real a cada uno, en todo el diálogo (3.4) */
    function speakersIn(text) {
        return [...new Set([...text.matchAll(/^\*\*([^*\n]{1,40}?):?\*\*\s*:?/gm)].map(m => m[1].trim()))];
    }

    function setupSpeakerRename(outputEl, initialText) {
        let text = initialText;
        const textEl = outputEl.querySelector('.ai-result-text');
        if (!textEl) return;
        const bar = document.createElement('div');
        bar.className = 'v3-speakers mb-3 flex flex-wrap items-center gap-2';
        textEl.before(bar);
        const draw = () => {
            const names = speakersIn(text);
            bar.innerHTML = names.length
                ? `<span class="text-[10px] font-bold uppercase tracking-widest text-slate-500">Renombrar:</span>` +
                  names.map(n => `<button class="chip-btn chip-primary" data-speaker="${escapeHtml(n)}" title="Cambiar este nombre en todo el diálogo">
                        <span class="material-symbols-outlined text-sm">edit</span> ${escapeHtml(n)}</button>`).join('')
                : '';
            textEl.innerHTML = formatAIResponse(text);
        };
        bar.addEventListener('click', async (e) => {
            const btn = e.target.closest('[data-speaker]');
            if (!btn) return;
            const oldName = btn.dataset.speaker;
            const newName = await window.ClipaV3.prompt(`¿Cómo se llama "${oldName}"? Se cambia en todos sus turnos.`,
                { title: 'Renombrar hablante', okText: 'Renombrar', placeholder: oldName });
            if (!newName || newName === oldName) return;
            const clean = newName.replace(/[*\n]/g, ' ').trim().slice(0, 40);
            if (!clean) return;
            const re = new RegExp('^\\*\\*' + escapeRegExp(oldName) + ':?\\*\\*(\\s*:)?', 'gm');
            text = text.replace(re, () => `**${clean}**:`);
            lastDialogue = text;
            draw();
            showToast(`"${oldName}" ahora es "${clean}"`, 'success');
        });
        draw();
    }

    /** Llama a /api/quotes y renderiza las cards con tiempos y botones de recorte */
    async function runQuotesWithTimes(outputEl, prefix) {
        outputEl.classList.remove('hidden');
        outputEl.innerHTML = `
            <div class="flex items-center gap-2 mb-3">
                <span class="material-symbols-outlined text-base text-accent">format_quote</span>
                <span class="font-bold text-white text-sm">Citas textuales</span>
                <div class="ml-auto w-4 h-4 border-2 border-slate-700 border-t-accent rounded-full animate-spin"></div>
            </div>
            <p class="text-slate-500 text-xs animate-pulse">Buscando las mejores citas con IA...</p>`;

        try {
            const reqBody = {
                transcript: currentTranscript,
                segments: currentSegments || [],
                groq_api_key: localStorage.getItem(GROQ_KEY_STORE) || undefined
            };
            const r    = await fetch(`${API_BASE}/quotes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(reqBody) });
            const data = await r.json();
            if (!r.ok) throw new Error(data.detail || 'Error en citas');

            renderQuoteCards(outputEl, data.quotes || [], prefix);

        } catch (err) {
            renderAnalyzeError(outputEl, err);
        }
    }

    /** Renders quote cards inside outputEl */
    function renderQuoteCards(outputEl, quotes, prefix) {
        if (!quotes.length) {
            outputEl.innerHTML = `<p class="text-slate-500 text-xs">No se encontraron citas destacables.</p>`;
            return;
        }

        lastQuotes = quotes.map(q => ({ quote: q.quote, note: q.note, start: q.has_time ? q.start : null }));
        const cardsHtml = quotes.map((q, i) => {
            const hasTime = q.has_time && q.start != null;
            const startFmt = hasTime ? formatHHMMSS(q.start) : null;
            const endFmt   = hasTime ? formatHHMMSS(q.end)   : null;
            const timeBadge = hasTime
                ? `<div class="quote-time-badge">
                    <span class="material-symbols-outlined text-[13px]">schedule</span>
                    ${startFmt} → ${endFmt}
                   </div>`
                : `<div class="quote-time-badge quote-time-unknown">
                    <span class="material-symbols-outlined text-[13px]">schedule</span>
                    Tiempo no localizado
                   </div>`;

            const clipBtn = hasTime
                ? `<button class="quote-clip-btn" data-start="${Number(q.start)}" data-end="${Number(q.end)}" title="Fijar este recorte">
                    <span class="material-symbols-outlined text-[13px]">content_cut</span> Recortar
                   </button>`
                : '';

            return `
            <div class="quote-card">
                <div class="quote-index">Cita ${i + 1}</div>
                <blockquote class="quote-text">&ldquo;${escapeHtml(q.quote)}&rdquo;</blockquote>
                <p class="quote-note">${escapeHtml(q.note)}</p>
                <div class="quote-actions">
                    ${timeBadge}
                    <div class="quote-buttons">
                        ${clipBtn}
                        <button class="quote-copy-btn" data-quote="${escapeHtml(q.quote)}" data-start="${hasTime ? Number(q.start) : ''}" title="Copia la cita con atribución, minuto y enlace">
                            <span class="material-symbols-outlined text-[13px]">content_copy</span> Copiar
                        </button>
                    </div>
                </div>
            </div>`;
        }).join('');

        outputEl.innerHTML = `
            <div class="flex items-center justify-between mb-4">
                <div class="flex items-center gap-2">
                    <span class="material-symbols-outlined text-base text-accent">format_quote</span>
                    <span class="font-bold text-white text-sm">Citas textuales</span>
                    <span class="text-[10px] text-slate-500 font-bold bg-white/5 px-2 py-0.5 rounded-full">${quotes.length} citas</span>
                </div>
                <button class="quotes-refresh-btn" title="Generar nuevas citas">
                    <span class="material-symbols-outlined text-[15px]">refresh</span> Nuevas citas
                </button>
            </div>
            <div class="quote-cards-list">${cardsHtml}</div>`;

        // Wire refresh button
        outputEl.querySelector('.quotes-refresh-btn')?.addEventListener('click', () => {
            runQuotesWithTimes(outputEl, prefix);
        });

        // Wire clip buttons
        outputEl.querySelectorAll('.quote-clip-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const start = parseFloat(btn.dataset.start);
                const end   = parseFloat(btn.dataset.end);
                const startFmt = formatHHMMSS(start);
                const endFmt   = formatHHMMSS(end);
                // Fill both clip inputs
                const cs = document.getElementById('clip-start');
                const ce = document.getElementById('clip-end');
                if (cs) cs.value = startFmt;
                if (ce) ce.value = endFmt;
                const ics = document.getElementById('inline-clip-start');
                const ice = document.getElementById('inline-clip-end');
                if (ics) ics.value = startFmt;
                if (ice) ice.value = endFmt;
                // Show inline clip tool if hidden
                document.getElementById('inline-clip-tool')?.classList.remove('hidden');
                showToast(`Recorte fijado: ${startFmt} → ${endFmt}`, 'success');
                // Visual feedback on the button
                btn.innerHTML = '<span class="material-symbols-outlined text-[13px]">check</span> Fijado';
                btn.classList.add('opacity-70');
                setTimeout(() => { btn.innerHTML = '<span class="material-symbols-outlined text-[13px]">content_cut</span> Recortar'; btn.classList.remove('opacity-70'); }, 2500);
            });
        });

        // Wire copy buttons
        outputEl.querySelectorAll('.quote-copy-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const start = btn.dataset.start === '' ? null : Number(btn.dataset.start);
                const text = window.ClipaV3 ? window.ClipaV3.formatQuote(btn.dataset.quote || '', { start }) : (btn.dataset.quote || '');
                navigator.clipboard.writeText(text);
                btn.innerHTML = '<span class="material-symbols-outlined text-[13px]">check</span> Copiada';
                setTimeout(() => { btn.innerHTML = '<span class="material-symbols-outlined text-[13px]">content_copy</span> Copiar'; }, 2000);
            });
        });
    }

    function renderAnalyzeError(outputEl, err) {
        const isRateLimit = err.message.includes('429') || err.message.includes('Límite') || err.message.includes('rate_limit');
        outputEl.innerHTML = isRateLimit
            ? `<div class="flex flex-col gap-3">
                <div class="flex items-start gap-3">
                    <span class="material-symbols-outlined text-amber-400 text-xl flex-shrink-0">warning</span>
                    <div>
                        <p class="font-bold text-amber-300 text-sm mb-1">Límite de Groq alcanzado</p>
                        <p class="text-slate-400 text-xs leading-relaxed">Alcanzaste el límite de tokens gratuitos por hoy. Podés:</p>
                    </div>
                </div>
                <ul class="text-xs text-slate-400 space-y-1 pl-4">
                    <li>• Esperá unos minutos e intentá de nuevo</li>
                    <li>• Configurá tu propia API key en <strong class="text-primary cursor-pointer" onclick="document.querySelector('[data-tab=history]')?.click()">Configuración →</strong></li>
                </ul>
               </div>`
            : `<div class="flex items-start gap-2">
                <span class="material-symbols-outlined text-red-400 text-base flex-shrink-0">error</span>
                <p class="text-red-400 text-xs">${err.message}</p>
              </div>`;
    }

    // ─── COPY / DOWNLOAD (card de video) ────────────────────────────────────────

    /**
     * Devuelve la transcripción con el mismo formato de párrafos que se ve en
     * pantalla pero en texto plano (\n\n entre párrafos), listo para copiar o .txt
     */
    /**
     * Divide un texto en párrafos ("punto y aparte") sin cambiar palabras:
     * respeta los párrafos existentes y parte los bloques largos en grupos de
     * oraciones de ~420 caracteres. Mismo criterio que ensure_paragraphs() del servidor.
     */
    function splitParagraphs(text, target = 420, max = 700) {
        const t = (text || '').trim();
        if (!t) return [];
        const blocks = t.includes('\n\n') ? t.split(/\n\s*\n/) : t.split('\n');
        const out = [];
        for (const raw of blocks) {
            const block = raw.trim();
            if (!block) continue;
            if (block.length <= max) { out.push(block); continue; }
            const sentences = block.match(/[^.!?…]+(?:[.!?…]+["'”»)]*|$)\s*/g) || [block];
            let current = '';
            for (const sRaw of sentences) {
                const sent = sRaw.trim();
                if (!sent) continue;
                if (current && current.length + sent.length + 1 > target) { out.push(current); current = sent; }
                else current = (current + ' ' + sent).trim();
            }
            if (current) out.push(current);
        }
        return out;
    }

    /** Minuto de inicio de cada párrafo (mismo orden que el texto del Word); [] si no hay tiempos. */
    function wordStarts() {
        if (!currentTranscript || !currentSegments?.length) return null;
        return getParagraphTimestamps(splitParagraphs(currentTranscript), currentSegments).map(v => (v == null ? null : v));
    }

    function getFormattedPlainText() {
        if (!currentTranscript) return '';
        return splitParagraphs(currentTranscript).join('\n\n');
    }

    copyTranscriptBtn?.addEventListener('click', () => {
        if (!currentTranscript) return;
        
        const title     = (titleEl?.textContent || 'Transcripción').trim();
        const uploader  = (uploaderEl?.textContent || '').trim();
        const desc      = (descriptionEl?.textContent || '').trim();
        const url       = (videoUrlInput?.value || '').trim();

        let metadataHeader = '';
        metadataHeader += `TÍTULO: ${title}\n`;
        if (uploader) metadataHeader += `AUTOR/CANAL: ${uploader}\n`;
        if (url)      metadataHeader += `ENLACE: ${url}\n`;
        if (desc)     metadataHeader += `\nDESCRIPCIÓN / COPY:\n${desc}\n`;
        
        metadataHeader += `\n${'─'.repeat(60)}\n`;
        metadataHeader += `TRANSCRIPCIÓN:\n${'─'.repeat(60)}\n\n`;

        const content = metadataHeader + getFormattedPlainText();
        
        navigator.clipboard.writeText(content);
        const orig = copyTranscriptBtn.innerHTML;
        copyTranscriptBtn.innerHTML = '<span class="material-symbols-outlined text-sm">check</span> COPIADO';
        setTimeout(() => { copyTranscriptBtn.innerHTML = orig; }, 2000);
    });

    // Guardado automático mientras se edita (y al terminar)
    let editSaveTimer = null;
    async function saveEditedTranscript(final = false) {
        const id = window.ClipaV3?.history.currentId;
        const textContainer = document.getElementById('transcript-text-container');
        if (textContainer && isEditing) currentTranscript = textContainer.innerText;
        if (!id) { if (final) showToast('Cambios aplicados (esta transcripción no está en el historial)', 'info'); return; }
        try {
            await window.ClipaV3.history.update(id, { transcript: currentTranscript });
            const status = document.getElementById('v3-edit-status');
            if (status) status.textContent = `Guardado ${new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}`;
            if (final) showToast('Cambios guardados', 'success');
        } catch (e) {
            showToast(`No se pudieron guardar los cambios: ${e.message}`, 'error');
        }
    }
    document.addEventListener('input', (e) => {
        if (!isEditing || e.target.id !== 'transcript-text-container') return;
        const status = document.getElementById('v3-edit-status');
        if (status) status.textContent = 'Editando...';
        clearTimeout(editSaveTimer);
        editSaveTimer = setTimeout(() => saveEditedTranscript(false), 1500);
    });

    editTranscriptBtn?.addEventListener('click', () => {
        const textContainer = document.getElementById('transcript-text-container');
        if (!textContainer) return;
        
        isEditing = !isEditing;
        if (isEditing) {
            textContainer.contentEditable = 'true';
            textContainer.focus();
            textContainer.style.border = '1px dashed #6366f1';
            textContainer.style.padding = '8px';
            textContainer.style.borderRadius = '8px';
            textContainer.style.background = 'rgba(255, 255, 255, 0.02)';
            editTranscriptBtn.innerHTML = '<span class="material-symbols-outlined text-sm">check</span> LISTO <span id="v3-edit-status" class="font-normal normal-case opacity-70">Se guarda solo</span>';
            editTranscriptBtn.classList.remove('bg-white/5');
            editTranscriptBtn.classList.add('bg-emerald-500/20', 'text-emerald-300');
        } else {
            textContainer.contentEditable = 'false';
            textContainer.style.border = 'none';
            textContainer.style.padding = '0';
            textContainer.style.background = 'none';
            editTranscriptBtn.innerHTML = '<span class="material-symbols-outlined text-sm">edit</span> EDITAR';
            editTranscriptBtn.classList.add('bg-white/5');
            editTranscriptBtn.classList.remove('bg-emerald-500/20', 'text-emerald-300');
            
            currentTranscript = textContainer.innerText;
            saveEditedTranscript(true);

        }
    });

    // Listen for inline input edits to sync currentTranscript
    document.getElementById('transcript-content')?.addEventListener('input', (e) => {
        const textContainer = document.getElementById('transcript-text-container');
        if (textContainer && e.target === textContainer) {
            currentTranscript = textContainer.innerText;
        }
    });

    downloadDocxBtn?.addEventListener('click', async () => {
        if (!currentTranscript) return;
        
        const title     = (titleEl?.textContent || 'Transcripción').trim();
        const uploader  = (uploaderEl?.textContent || '').trim();
        const desc      = (descriptionEl?.textContent || '').trim();
        const url       = (videoUrlInput?.value || '').trim();
        const safeTitle = title.substring(0, 60).replace(/[/\\?%*:|"<>]/g, '-');

        const origHtml = downloadDocxBtn.innerHTML;
        downloadDocxBtn.innerHTML = '<span class="material-symbols-outlined text-lg animate-spin">progress_activity</span> Generando...';
        downloadDocxBtn.disabled = true;

        try {
            const r = await fetch(`${API_BASE}/export-docx`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    title,
                    uploader,
                    url,
                    description: desc,
                    transcript: getFormattedPlainText(),
                    starts: wordStarts(),
                    quotes: lastQuotes,
                    dialogue: lastDialogue
                })
            });

            if (!r.ok) throw new Error('Error al generar DOCX en el servidor');

            const blob = await r.blob();
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = `${safeTitle}.docx`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 10000);

            downloadDocxBtn.innerHTML = '<span class="material-symbols-outlined text-lg">check</span> Descargado';
            setTimeout(() => { downloadDocxBtn.innerHTML = origHtml; downloadDocxBtn.disabled = false; }, 2500);
        } catch (err) {
            showToast(err.message, 'error');
            downloadDocxBtn.innerHTML = origHtml;
            downloadDocxBtn.disabled = false;
        }
    });

    downloadTxtBtn?.addEventListener('click', async () => {
        if (!currentTranscript) return;

        const title     = (titleEl?.textContent || 'Transcripción').trim();
        const uploader  = (uploaderEl?.textContent || '').trim();
        const desc      = (descriptionEl?.textContent || '').trim();
        const url       = (videoUrlInput?.value || '').trim();

        const safeTitle = title.substring(0, 60).replace(/[/\\?%*:|"<>]/g, '-');

        let metadataHeader = '';
        metadataHeader += `TÍTULO: ${title}\n`;
        if (uploader) metadataHeader += `AUTOR/CANAL: ${uploader}\n`;
        if (url)      metadataHeader += `ENLACE: ${url}\n`;
        if (desc)     metadataHeader += `\nDESCRIPCIÓN / COPY:\n${desc}\n`;
        
        metadataHeader += `\n${'─'.repeat(60)}\n`;
        metadataHeader += `TRANSCRIPCIÓN:\n${'─'.repeat(60)}\n\n`;

        const content = metadataHeader + getFormattedPlainText();

        // Feedback visual
        const origHtml = downloadTxtBtn.innerHTML;
        downloadTxtBtn.innerHTML = '<span class="material-symbols-outlined text-lg animate-spin">progress_activity</span> Generando...';
        downloadTxtBtn.disabled = true;

        try {
            if (typeof JSZip === 'undefined') throw new Error('JSZip no cargó');

            const zip  = new JSZip();
            zip.file(`${safeTitle}.txt`, content, { binary: false });

            const blob = await zip.generateAsync({
                type: 'blob',
                compression: 'DEFLATE',
                compressionOptions: { level: 6 }
            });

            const a = document.createElement('a');
            a.href     = URL.createObjectURL(blob);
            a.download = `${safeTitle}.zip`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 10000);

            downloadTxtBtn.innerHTML = '<span class="material-symbols-outlined text-lg">check</span> Descargado';
            setTimeout(() => { downloadTxtBtn.innerHTML = origHtml; downloadTxtBtn.disabled = false; }, 2500);

        } catch (err) {
            // Fallback a .txt si JSZip falla
            console.warn('JSZip no disponible, descargando .txt:', err);
            const a = document.createElement('a');
            a.href     = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
            a.download = `${safeTitle}.txt`;
            a.click();
            downloadTxtBtn.innerHTML = origHtml;
            downloadTxtBtn.disabled  = false;
        }
    });



    downloadThumbBtn?.addEventListener('click', () => { if (currentMaxResThumbnail) window.open(currentMaxResThumbnail, '_blank'); });

    // ─── PROGRESS ────────────────────────────────────────────────────────────────
    function updateProgress(val, text) {
        if (progressFill)       progressFill.style.width      = `${val}%`;
        if (progressPercentage) progressPercentage.textContent = `${val}%`;
        if (text && progressText) progressText.textContent    = text;
    }

    // ─── TOAST ───────────────────────────────────────────────────────────────────
    function showToast(message, type = 'info', duration = 3500) {
        const colors = { error: 'bg-red-500/90', success: 'bg-emerald-600/90', info: 'bg-slate-700/90' };
        const icons  = { error: 'error', success: 'check_circle', info: 'info' };
        const toast  = document.createElement('div');
        toast.className = `fixed bottom-24 lg:bottom-8 left-1/2 -translate-x-1/2 z-[200] flex items-center gap-3 px-5 py-3 rounded-2xl text-onaccent text-sm font-semibold shadow-2xl ${colors[type]} fade-in`;
        toast.innerHTML = `<span class="material-symbols-outlined text-lg">${icons[type]}</span>`;
        const msg = document.createElement('span');
        msg.textContent = message;   // texto plano: evita inyectar HTML
        toast.appendChild(msg);
        document.body.appendChild(toast);
        setTimeout(() => { toast.style.opacity = '0'; setTimeout(() => toast.remove(), 400); }, duration);
    }

    // Avisos del servidor (p. ej. "parte de la transcripción quedó sin limpieza IA")
    function showWarnings(warnings) {
        (warnings || []).forEach((w, i) => setTimeout(() => showToast(w, 'info', 8000), i * 600));
    }

    /**
     * Formatea la respuesta de la IA convirtiendo markdown básico a HTML
     * y dividiendo el texto en párrafos legibles automáticamente.
     */
    function formatAIResponse(text) {
        if (!text) return "";

        // (Los timestamps de subtítulos ya se limpian en el servidor; acá NO se tocan
        //  horarios como "10:30" porque pueden ser datos de la nota.)

        // 1. Escapar HTML básico por seguridad
        let t = text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');

        // 2. Markdown → HTML
        t = t
            .replace(/\*\*(.*?)\*\*/g, '<strong class="text-white font-bold">$1</strong>')
            .replace(/\*(.*?)\*/g, '<em>$1</em>')
            // Bullet points: • o - al inicio de línea
            .replace(/^[•\-]\s+(.+)$/gm, '<li class="ml-4 list-disc">$1</li>');

        // 3. Dividir en párrafos
        if (t.includes('\n\n')) {
            // Texto con párrafos explícitos (respuesta de IA limpiada)
            return t.split('\n\n')
                .map(p => p.trim())
                .filter(p => p)
                .map(p => {
                    const inner = p.replace(/\n/g, '<br>');
                    if (inner.includes('<li')) return `<ul class="space-y-1 mb-4">${inner}</ul>`;
                    return `<p class="transcript-paragraph">${inner}</p>`;
                })
                .join('');
        }

        if (t.includes('\n')) {
            // Texto con saltos simples
            return t.split('\n')
                .filter(l => l.trim())
                .map(l => `<p class="transcript-paragraph">${l}</p>`)
                .join('');
        }

        // 4. Texto plano sin saltos — dividir por oraciones de a 3 (más respirable)
        const sentences = t.match(/[^.!?]+[.!?]+["']?\s*/g);
        if (sentences && sentences.length > 2) {
            const paragraphs = [];
            const groupSize = sentences.length > 20 ? 3 : 4; // grupos más chicos para transcripciones largas
            for (let i = 0; i < sentences.length; i += groupSize) {
                const chunk = sentences.slice(i, i + groupSize).join('').trim();
                if (chunk) paragraphs.push(`<p class="transcript-paragraph">${chunk}</p>`);
            }
            return paragraphs.join('');
        }

        // 5. Último recurso: texto sin signos de puntuación.
        // Dividir en párrafos cada 55 palabras.
        const words = t.split(/\s+/).filter(w => w);
        if (words.length > 55) {
            const paragraphs = [];
            for (let i = 0; i < words.length; i += 55) {
                const chunk = words.slice(i, i + 55).join(' ').trim();
                if (chunk) paragraphs.push(`<p class="transcript-paragraph">${chunk}</p>`);
            }
            return paragraphs.join('');
        }

        // Texto corto: párrafo único
        return `<p class="transcript-paragraph">${t}</p>`;
    }
    // ─── AI CHAT LOGIC ──────────────────────────────────────────────────────────
    const chatInput    = document.getElementById('chat-input');
    const chatSendBtn  = document.getElementById('chat-send-btn');
    const chatResponse = document.getElementById('chat-response');

    chatSendBtn?.addEventListener('click', async () => {
        const question = chatInput?.value.trim();
        if (!question) return;
        if (!currentTranscript) { showToast('Esperá a que termine la transcripción', 'error'); return; }

        // Agregar mensaje del usuario al historial
        const chatHistory = document.getElementById('chat-history');
        if (chatHistory) {
            const userBubble = document.createElement('div');
            userBubble.className = 'flex items-start gap-3 justify-end fade-in';
            userBubble.innerHTML = `
                <div class="bg-primary/20 border border-primary/20 rounded-2xl rounded-tr-sm px-4 py-2.5 text-sm text-slate-200 max-w-[85%]">
                    ${question.replace(/</g, '&lt;')}
                </div>
                <span class="material-symbols-outlined text-primary text-base mt-0.5 flex-shrink-0">person</span>`;
            chatHistory.appendChild(userBubble);
        }

        chatInput.value = '';
        chatInput.disabled = true;
        chatSendBtn.disabled = true;

        // Burbuja de carga
        const loadingBubble = document.createElement('div');
        loadingBubble.className = 'flex items-start gap-3 fade-in';
        loadingBubble.innerHTML = `
            <span class="material-symbols-outlined text-primary text-base mt-0.5 flex-shrink-0">smart_toy</span>
            <div class="bg-white/5 border border-white/5 rounded-2xl rounded-tl-sm px-4 py-3 text-sm text-slate-400 flex items-center gap-2">
                <div class="w-3 h-3 border-2 border-primary/20 border-t-primary rounded-full animate-spin"></div>
                Pensando...
            </div>`;
        chatHistory?.appendChild(loadingBubble);
        chatResponse?.classList.remove('hidden');
        loadingBubble.scrollIntoView({ behavior: 'smooth', block: 'end' });

        try {
            const r = await fetch(`${API_BASE}/chat`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ 
                    url: videoUrlInput.value, 
                    question: question,
                    transcript: currentTranscript,
                    groq_api_key: localStorage.getItem(GROQ_KEY_STORE) || undefined
                })
            });
            const data = await r.json();
            if (!r.ok) throw new Error(data.detail || 'Error en el chat');

            // Reemplazar burbuja de carga con la respuesta
            loadingBubble.innerHTML = `
                <span class="material-symbols-outlined text-primary text-base mt-0.5 flex-shrink-0">smart_toy</span>
                <div class="bg-white/5 border border-white/5 rounded-2xl rounded-tl-sm px-4 py-2.5 text-sm text-slate-200 leading-relaxed whitespace-pre-wrap max-w-[85%]">
                    ${formatAIResponse(data.answer)}
                </div>`;
        } catch (err) {
            loadingBubble.innerHTML = `
                <span class="material-symbols-outlined text-red-400 text-base mt-0.5 flex-shrink-0">error</span>
                <div class="bg-red-500/10 border border-red-500/20 rounded-2xl px-4 py-2.5 text-sm text-red-400">${escapeHtml(err.message)}</div>`;
        } finally {
            chatInput.disabled = false;
            chatSendBtn.disabled = false;
            chatInput.focus();
            loadingBubble.scrollIntoView({ behavior: 'smooth', block: 'end' });
        }
    });

    chatInput?.addEventListener('keypress', e => { if (e.key === 'Enter') chatSendBtn?.click(); });

    // ─── SYSTEM MAINTENANCE ─────────────────────────────────────────────────────
    const callSystemEndpoint = async (endpoint, btn) => {
        const originalHtml = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = `<div class="w-10 h-10 rounded-lg bg-white/5 flex items-center justify-center animate-spin"><span class="material-symbols-outlined">sync</span></div><div class="text-left"><p class="text-sm font-bold text-white">Procesando...</p></div>`;
        
        try {
            const r = await adminFetch(`${API_BASE}/system/${endpoint}`, { method: 'POST' });
            const d = await r.json();
            if (r.ok) {
                showToast(d.message, 'success', 9000);
            } else {
                throw new Error(d.error || d.detail || 'Fallo en la operacion');
            }
        } catch (e) {
            showToast(e.message, 'error');
        } finally {
            btn.disabled = false;
            btn.innerHTML = originalHtml;
        }
    };

    document.getElementById('system-update-app-btn')?.addEventListener('click', (e) => callSystemEndpoint('update-app', e.currentTarget));
    document.getElementById('system-update-engine-btn')?.addEventListener('click', (e) => callSystemEndpoint('update-engine', e.currentTarget));
    document.getElementById('system-reset-btn')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        if (await window.ClipaV3.confirm('Se vacía la carpeta de descargas y la caché de transcripciones. Tu historial no se toca.',
            { title: '¿Resetear?', okText: 'Resetear', danger: true })) {
            callSystemEndpoint('reset', btn);
        }
    });

    historySearchInput?.addEventListener('input', (e) => {
        renderHistory(e.target.value);
    });

    transcriptContent?.addEventListener('click', (e) => {
        const timeChip = e.target.closest('.time-chip');
        if (timeChip) {
            const timeVal = timeChip.dataset.time;
            navigator.clipboard.writeText(`[${timeVal}]`);
            showToast(`Copiado tiempo: [${timeVal}]`, 'success');
        }
    });


    // ─── BUSCAR Y REEMPLAZAR EN LA TRANSCRIPCIÓN (3.4) ───────────────────────────
    function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
    function wordRegex(find) {
        return new RegExp('(?<![\\p{L}\\p{N}_])' + escapeRegExp(find) + '(?![\\p{L}\\p{N}_])', 'giu');
    }

    function countInTranscript(find) {
        if (!find || !currentTranscript) return 0;
        return (currentTranscript.match(wordRegex(find)) || []).length;
    }

    async function replaceInTranscript(find, replacement) {
        const re = wordRegex(find);
        currentTranscript = currentTranscript.replace(re, () => replacement);
        currentSegments = (currentSegments || []).map(seg => {
            const out = { ...seg, text: String(seg.text || '').replace(re, () => replacement) };
            if (Array.isArray(seg.words)) out.words = seg.words.map(w => ({ ...w, w: String(w.w || '').replace(re, () => replacement) }));
            return out;
        });
        const container = document.getElementById('transcript-text-container');
        if (container) container.innerHTML = formatCleanTextWithTimestamps(currentTranscript, currentSegments);
        const id = window.ClipaV3?.history.currentId;
        if (id) {
            try { await window.ClipaV3.history.update(id, { transcript: currentTranscript, segments: currentSegments }); }
            catch (e) { showToast(`No se pudo guardar en el historial: ${e.message}`, 'error'); }
        }
    }

    document.getElementById('replace-transcript-btn')?.addEventListener('click', async () => {
        if (!currentTranscript) return;
        if (isEditing) { showToast('Primero tocá LISTO para terminar de editar', 'info'); return; }
        const V3 = window.ClipaV3;
        const find = await V3.prompt('¿Qué palabra o frase querés cambiar? (se busca palabra completa, sin importar mayúsculas)',
            { title: 'Buscar y reemplazar', okText: 'Buscar', placeholder: 'Ej.: Yemini' });
        if (!find) return;
        const n = countInTranscript(find);
        if (!n) { showToast(`No aparece "${find}" en la transcripción`, 'info'); return; }
        const repl = await V3.prompt(`"${find}" aparece ${n} ${n === 1 ? 'vez' : 'veces'}. ¿Por qué lo reemplazo?`,
            { title: 'Buscar y reemplazar', okText: `Reemplazar ${n}`, placeholder: 'Ej.: Gemini' });
        if (!repl) return;
        await replaceInTranscript(find, repl);
        showToast(`${n} ${n === 1 ? 'cambio hecho' : 'cambios hechos'}`, 'success');
        if (await V3.confirm(`¿Agregar "${find} = ${repl}" al glosario para que se corrija solo en las próximas transcripciones?`,
                { title: 'Glosario', okText: 'Agregar', cancelText: 'No' })) {
            try {
                const st = await V3.api('/settings');
                const line = `${find} = ${repl}`;
                const glossary = ((st.glossary || '').trim() + '\n' + line).trim();
                await V3.api('/settings', { method: 'PUT', body: { glossary } });
                showToast('Agregado al glosario', 'success');
            } catch (e) { showToast(e.message, 'error'); }
        }
    });

    // ─── PUENTE CON v3.js ────────────────────────────────────────────────────────
    window.Clipa = {
        API_BASE, showToast, switchTab, escapeHtml, detectPlatformFromUrl,
        openHistory: (id) => window._hist.load(id),
        processAudioFile, processVideoFile,
        formatText: (text, segments) => formatCleanTextWithTimestamps(text, segments),
        formatAI: (text) => formatAIResponse(text),
        getTranscript: () => currentTranscript || '',
        getMeta: () => ({
            title: (titleEl?.textContent || '').trim(),
            uploader: (uploaderEl?.textContent || '').trim(),
            url: (videoUrlInput?.value || '').trim(),
        }),
        getFormat: () => formatSelect?.value || 'best',
        getQuality: () => getVideoQuality(),
        serverHasGroq: false,
    };
    document.dispatchEvent(new CustomEvent('clipa:ready'));
});
