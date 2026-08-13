(() => {
  // ========== State ==========
  let peer = null;
  let conn = null;
  let isHost = false;
  let roomId = null;
  let isPlaying = false;
  let isSeeking = false;
  let lastSyncTime = 0;
  const SYNC_THRESHOLD = 0.4; // seconds difference to force seek

  // ========== DOM ==========
  const $ = (id) => document.getElementById(id);
  const connectionPanel = $('connection-panel');
  const playerPanel = $('player-panel');
  const roomInfo = $('room-info');
  const roomCodeEl = $('room-code');
  const shareLinkEl = $('share-link');
  const statusEl = $('status');
  const connStatus = $('conn-status');
  const roleBadge = $('role-badge');
  const audio = $('audio');
  const progress = $('progress');
  const currentTimeEl = $('current-time');
  const durationEl = $('duration');
  const btnPlay = $('btn-play');
  const iconPlay = btnPlay.querySelector('.icon-play');
  const iconPause = btnPlay.querySelector('.icon-pause');
  const visualizer = document.querySelector('.visualizer');
  const trackTitle = $('track-title');
  const trackStatus = $('track-status');
  const audioUrlInput = $('audio-url');
  const urlSection = $('url-section');
  const toastEl = $('toast');

  // ========== Utils ==========
  function showToast(msg, duration = 2500) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    setTimeout(() => toastEl.classList.add('hidden'), duration);
  }

  function formatTime(sec) {
    if (!isFinite(sec) || isNaN(sec)) return '۰:۰۰';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return toPersianNum(`${m}:${s.toString().padStart(2, '0')}`);
  }

  function toPersianNum(str) {
    return str.replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]);
  }

  function generateRoomId() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let id = '';
    for (let i = 0; i < 6; i++) {
      id += chars[Math.floor(Math.random() * chars.length)];
    }
    return id;
  }

  function getShareLink(id) {
    const url = new URL(window.location.href);
    url.searchParams.set('room', id);
    return url.toString();
  }

  // ========== PeerJS Setup ==========
  function initPeer(id = null) {
    return new Promise((resolve, reject) => {
      const options = {
        debug: 1,
        config: {
          iceServers: [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' }
          ]
        }
      };

      peer = id ? new Peer(id, options) : new Peer(options);

      peer.on('open', (assignedId) => {
        roomId = assignedId;
        resolve(assignedId);
      });

      peer.on('error', (err) => {
        console.error('Peer error:', err);
        if (err.type === 'unavailable-id') {
          showToast('این کد اتاق قبلاً استفاده شده. دوباره تلاش کنید.');
          reject(err);
        } else if (err.type === 'peer-unavailable') {
          showToast('اتاق پیدا نشد یا دوست آفلاین است.');
          statusEl.textContent = 'اتصال برقرار نشد';
          statusEl.className = 'status error';
        } else {
          showToast('خطا در اتصال: ' + err.type);
        }
      });

      peer.on('disconnected', () => {
        console.log('Peer disconnected, trying to reconnect...');
        peer.reconnect();
      });

      peer.on('connection', (incoming) => {
        if (conn && conn.open) {
          incoming.close();
          return;
        }
        setupConnection(incoming);
      });
    });
  }

  function setupConnection(connection) {
    conn = connection;

    conn.on('open', () => {
      console.log('Data channel open');
      onConnected();
    });

    conn.on('data', (data) => {
      handleRemoteData(data);
    });

    conn.on('close', () => {
      onDisconnected();
    });

    conn.on('error', (err) => {
      console.error('Conn error', err);
      showToast('خطا در ارتباط با دوست');
    });
  }

  function onConnected() {
    statusEl.textContent = 'متصل شدید! 🎉';
    statusEl.className = 'status connected';
    connStatus.textContent = 'متصل';
    roleBadge.textContent = isHost ? 'میزبان (کنترل کامل)' : 'مهمان';

    connectionPanel.classList.add('hidden');
    playerPanel.classList.remove('hidden');

    // Host can control URL more freely; guest can also load but host overrides
    if (!isHost) {
      // Guest waits for host to send track
      trackStatus.textContent = 'در انتظار آهنگ از میزبان...';
    }

    showToast(isHost ? 'دوست به اتاق پیوست!' : 'به اتاق متصل شدید!');
  }

  function onDisconnected() {
    connStatus.textContent = 'قطع شده';
    connStatus.style.background = 'rgba(248,113,113,0.2)';
    connStatus.style.color = 'var(--danger)';
    showToast('ارتباط قطع شد');
    if (isPlaying) {
      audio.pause();
      isPlaying = false;
      updatePlayUI();
    }
  }

  // ========== Messaging ==========
  function send(data) {
    if (conn && conn.open) {
      try {
        conn.send(data);
      } catch (e) {
        console.warn('Send failed', e);
      }
    }
  }

  function handleRemoteData(data) {
    if (!data || !data.type) return;

    switch (data.type) {
      case 'play':
        syncPlay(data.time);
        break;
      case 'pause':
        syncPause(data.time);
        break;
      case 'seek':
        syncSeek(data.time);
        break;
      case 'load':
        loadTrack(data.url, data.title || 'آهنگ مشترک', false);
        break;
      case 'sync-request':
        // Host responds with current state
        if (isHost) {
          send({
            type: 'sync-response',
            time: audio.currentTime,
            playing: !audio.paused,
            url: audio.src || null,
            title: trackTitle.textContent
          });
        }
        break;
      case 'sync-response':
        if (data.url && audio.src !== data.url) {
          loadTrack(data.url, data.title || 'آهنگ مشترک', false).then(() => {
            applySyncState(data);
          });
        } else {
          applySyncState(data);
        }
        break;
    }
  }

  function applySyncState(data) {
    if (typeof data.time === 'number') {
      const diff = Math.abs(audio.currentTime - data.time);
      if (diff > SYNC_THRESHOLD) {
        audio.currentTime = data.time;
      }
    }
    if (data.playing && audio.paused) {
      audio.play().catch(() => {});
      isPlaying = true;
      updatePlayUI();
    } else if (!data.playing && !audio.paused) {
      audio.pause();
      isPlaying = false;
      updatePlayUI();
    }
  }

  // ========== Playback Sync ==========
  function syncPlay(time) {
    if (typeof time === 'number' && Math.abs(audio.currentTime - time) > SYNC_THRESHOLD) {
      audio.currentTime = time;
    }
    audio.play().catch(e => console.warn('Play blocked', e));
    isPlaying = true;
    updatePlayUI();
  }

  function syncPause(time) {
    if (typeof time === 'number') {
      audio.currentTime = time;
    }
    audio.pause();
    isPlaying = false;
    updatePlayUI();
  }

  function syncSeek(time) {
    if (typeof time === 'number') {
      audio.currentTime = time;
    }
  }

  // ========== Local Controls ==========
  function togglePlay() {
    if (!audio.src) {
      showToast('ابتدا لینک آهنگ را بارگذاری کنید');
      return;
    }

    if (audio.paused) {
      const t = audio.currentTime;
      audio.play().then(() => {
        isPlaying = true;
        updatePlayUI();
        send({ type: 'play', time: t });
      }).catch(e => {
        showToast('پخش مسدود شد. روی صفحه کلیک کنید و دوباره تلاش کنید.');
      });
    } else {
      const t = audio.currentTime;
      audio.pause();
      isPlaying = false;
      updatePlayUI();
      send({ type: 'pause', time: t });
    }
  }

  function updatePlayUI() {
    if (isPlaying) {
      iconPlay.classList.add('hidden');
      iconPause.classList.remove('hidden');
      visualizer.classList.add('playing');
    } else {
      iconPlay.classList.remove('hidden');
      iconPause.classList.add('hidden');
      visualizer.classList.remove('playing');
    }
  }

  function requestSync() {
    if (conn && conn.open) {
      send({ type: 'sync-request' });
      showToast('درخواست همگام‌سازی ارسال شد');
    }
  }

  // ========== Track Loading ==========
  async function loadTrack(url, title = 'آهنگ مشترک', broadcast = true) {
    if (!url) return;

    try {
      audio.src = url;
      audio.load();

      trackTitle.textContent = title || extractTitle(url);
      trackStatus.textContent = 'در حال بارگذاری...';

      await new Promise((resolve, reject) => {
        const onCanPlay = () => {
          audio.removeEventListener('canplay', onCanPlay);
          audio.removeEventListener('error', onError);
          resolve();
        };
        const onError = () => {
          audio.removeEventListener('canplay', onCanPlay);
          audio.removeEventListener('error', onError);
          reject(new Error('load failed'));
        };
        audio.addEventListener('canplay', onCanPlay);
        audio.addEventListener('error', onError);
        // Timeout
        setTimeout(() => reject(new Error('timeout')), 15000);
      });

      trackStatus.textContent = 'آماده پخش';
      durationEl.textContent = formatTime(audio.duration);
      progress.max = audio.duration || 100;

      if (broadcast && isHost) {
        send({ type: 'load', url, title: trackTitle.textContent });
      }

      showToast('آهنگ بارگذاری شد');
    } catch (e) {
      console.error(e);
      trackStatus.textContent = 'خطا در بارگذاری';
      showToast('نتوانستیم آهنگ را بارگذاری کنیم. لینک مستقیم و بدون محدودیت CORS لازم است.');
    }
  }

  function extractTitle(url) {
    try {
      const name = url.split('/').pop().split('?')[0];
      return decodeURIComponent(name) || 'آهنگ مشترک';
    } catch {
      return 'آهنگ مشترک';
    }
  }

  // ========== Event Listeners ==========
  $('btn-create').addEventListener('click', async () => {
    try {
      const id = generateRoomId();
      await initPeer(id);
      isHost = true;
      roomCodeEl.textContent = id;
      shareLinkEl.value = getShareLink(id);
      roomInfo.classList.remove('hidden');
      statusEl.textContent = 'در انتظار اتصال دوست...';
      statusEl.className = 'status waiting';
      showToast('اتاق ساخته شد! کد را برای دوستت بفرست');
    } catch (e) {
      console.error(e);
    }
  });

  $('btn-join').addEventListener('click', async () => {
    const code = $('room-input').value.trim().toUpperCase();
    if (!code || code.length < 4) {
      showToast('کد اتاق معتبر وارد کنید');
      return;
    }
    try {
      await initPeer(); // random id for guest
      isHost = false;
      roomId = code;
      roomCodeEl.textContent = code;
      shareLinkEl.value = getShareLink(code);
      roomInfo.classList.remove('hidden');
      statusEl.textContent = 'در حال اتصال...';
      statusEl.className = 'status waiting';

      const connection = peer.connect(code, { reliable: true });
      setupConnection(connection);

      // Timeout for connection
      setTimeout(() => {
        if (!conn || !conn.open) {
          statusEl.textContent = 'اتصال برقرار نشد. کد را بررسی کنید.';
          statusEl.className = 'status error';
        }
      }, 10000);
    } catch (e) {
      console.error(e);
    }
  });

  $('btn-copy').addEventListener('click', () => {
    navigator.clipboard.writeText(roomCodeEl.textContent).then(() => {
      showToast('کد کپی شد');
    });
  });

  $('btn-copy-link').addEventListener('click', () => {
    navigator.clipboard.writeText(shareLinkEl.value).then(() => {
      showToast('لینک کپی شد');
    });
  });

  $('btn-load').addEventListener('click', () => {
    const url = audioUrlInput.value.trim();
    if (!url) {
      showToast('لینک را وارد کنید');
      return;
    }
    loadTrack(url, extractTitle(url), true);
  });

  btnPlay.addEventListener('click', togglePlay);
  $('btn-sync').addEventListener('click', requestSync);

  progress.addEventListener('input', () => {
    isSeeking = true;
  });

  progress.addEventListener('change', () => {
    const t = parseFloat(progress.value);
    audio.currentTime = t;
    send({ type: 'seek', time: t });
    isSeeking = false;
  });

  $('volume').addEventListener('input', (e) => {
    audio.volume = parseFloat(e.target.value);
  });

  // Audio events
  audio.addEventListener('timeupdate', () => {
    if (!isSeeking) {
      progress.value = audio.currentTime;
      currentTimeEl.textContent = formatTime(audio.currentTime);
    }
  });

  audio.addEventListener('ended', () => {
    isPlaying = false;
    updatePlayUI();
    send({ type: 'pause', time: audio.duration });
  });

  audio.addEventListener('play', () => {
    isPlaying = true;
    updatePlayUI();
  });

  audio.addEventListener('pause', () => {
    isPlaying = false;
    updatePlayUI();
  });

  // Auto-join from URL
  window.addEventListener('load', () => {
    const params = new URLSearchParams(window.location.search);
    const room = params.get('room');
    if (room) {
      $('room-input').value = room.toUpperCase();
      // Optional: auto click join after short delay
      setTimeout(() => {
        if ($('room-input').value) {
          // User still needs to click or we can auto
          showToast('کد اتاق از لینک خوانده شد. روی «ورود به اتاق» کلیک کنید');
        }
      }, 500);
    }
  });

  // Keep alive / periodic soft sync from host
  setInterval(() => {
    if (isHost && conn && conn.open && isPlaying) {
      // Soft correction if drift
      send({
        type: 'seek',
        time: audio.currentTime
      });
    }
  }, 8000);
})();
