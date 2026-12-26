/* =====================================================================
   studio-builder.js — Internal Admin 3D & Multi-Angle Studio Builder
   Lets store owners & admins attach production-grade 3D inspection media
   to any product SKU with zero schema migrations:
     1. 360° Spin from Video (in-browser canvas frame extractor)
     2. Multi-Angle Photo Sequence (reorder, label, rotate, spin mode)
     3. Real-Time WebGL 3D Model (.glb / .gltf upload or HTTPS URL)
   Uploads directly to Supabase Storage (`product-images`) and persists
   metadata in `store_settings.settings.productMedia[sku]`.
   ===================================================================== */
(function () {
  'use strict';

  var api = null;
  var activeSku = '';
  var activeTab = 'video';
  var draft = {
    spinFrames: [],   // [{ url?, blob?, mime?, ext?, label }]
    anglePhotos: [],  // [{ url?, blob?, mime?, ext?, label }]
    modelUrl: '',
    modelFile: null,
    spinMode: 'loop'
  };
  var videoDuration = 0;
  var videoObjectUrl = '';
  var spinPreviewHandle = null;
  var modelPreviewHandle = null;
  var publishing = false;
  var extracting = false;
  var removeArmed = false;
  var removeTimer = null;

  var DEFAULT_LABELS = ['Front', 'Right 3/4', 'Right Side', 'Back 3/4', 'Back', 'Left 3/4', 'Left Side', 'Top / Detail'];

  function $(id) { return document.getElementById(id); }

  function setStatus(text, tone) {
    var el = $('studioMsg');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'msg' + (tone === 'err' ? ' err' : tone === 'ok' ? ' ok' : '');
  }

  function make(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null) el.textContent = text;
    return el;
  }

  function safeSegment(raw) {
    return String(raw || 'item').trim().replace(/[^a-z0-9-_]/gi, '-').replace(/-+/g, '-') || 'item';
  }

  function disposePreviews() {
    if (spinPreviewHandle && spinPreviewHandle.dispose) {
      spinPreviewHandle.dispose();
      spinPreviewHandle = null;
    }
    if (modelPreviewHandle && modelPreviewHandle.dispose) {
      modelPreviewHandle.dispose();
      modelPreviewHandle = null;
    }
  }

  function revokeDraftBlobs(list) {
    (list || []).forEach(function (f) {
      if (f && f.blob && f.previewUrl) {
        try { URL.revokeObjectURL(f.previewUrl); } catch (e) {}
      }
    });
  }

  function supportsWebP() {
    try {
      var c = document.createElement('canvas');
      c.width = 4;
      c.height = 4;
      return c.toDataURL('image/webp').indexOf('data:image/webp') === 0;
    } catch (e) {
      return false;
    }
  }

  function canvasToBlob(canvas, mime, quality) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) {
        if (blob) resolve(blob);
        else reject(new Error('Could not encode frame image.'));
      }, mime, quality);
    });
  }

  function summarizeMedia(media) {
    if (!media) return '1 photo';
    var parts = [];
    if (media.modelUrl) parts.push('3D');
    if (Array.isArray(media.spinFrames) && media.spinFrames.length > 1) parts.push(media.spinFrames.length + ' spin');
    if (Array.isArray(media.anglePhotos) && media.anglePhotos.length > 0) parts.push(media.anglePhotos.length + ' angles');
    return parts.length ? parts.join(' · ') : '1 photo';
  }

  function getItemBySku(sku) {
    var list = api ? api.getProducts() : [];
    return list.find(function (p) { return p.sku === sku; }) || null;
  }

  function refreshSkuList(keepSku) {
    var sel = $('studioSkuSelect');
    if (!sel || !api) return;
    var products = api.getProducts();
    var allMedia = api.getMediaMap();
    var prev = keepSku || activeSku || (products[0] && products[0].sku) || '';

    sel.replaceChildren();
    if (!products.length) {
      var opt = make('option', '', 'No inventory items yet');
      opt.value = '';
      sel.appendChild(opt);
      activeSku = '';
      updateHeaderSummary();
      return;
    }
    products.forEach(function (p) {
      var label = p.sku + ' — ' + p.title + ' [' + summarizeMedia(allMedia[p.sku]) + ']';
      var opt = make('option', '', label);
      opt.value = p.sku;
      sel.appendChild(opt);
    });
    if (products.some(function (p) { return p.sku === prev; })) {
      sel.value = prev;
      if (activeSku !== prev) loadSku(prev);
      else updateHeaderSummary();
    } else {
      sel.value = products[0].sku;
      loadSku(products[0].sku);
    }
  }

  function loadSku(sku) {
    revokeDraftBlobs(draft.spinFrames);
    revokeDraftBlobs(draft.anglePhotos);
    activeSku = sku || '';
    var allMedia = api ? api.getMediaMap() : {};
    var saved = (sku && allMedia[sku]) || {};

    draft = {
      spinFrames: Array.isArray(saved.spinFrames) ? saved.spinFrames.map(function (f) { return Object.assign({}, f); }) : [],
      anglePhotos: Array.isArray(saved.anglePhotos) ? saved.anglePhotos.map(function (f) { return Object.assign({}, f); }) : [],
      modelUrl: saved.modelUrl || '',
      modelFile: null,
      spinMode: saved.spinMode === 'pendulum' ? 'pendulum' : 'loop'
    };

    if ($('studioSpinMode')) $('studioSpinMode').value = draft.spinMode;
    if ($('studioModelUrl')) $('studioModelUrl').value = draft.modelUrl;
    if ($('studioModelFile')) $('studioModelFile').value = '';
    if ($('studioSkuSelect') && sku) $('studioSkuSelect').value = sku;

    setStatus('', '');
    updateHeaderSummary();
    renderAllStrips();
    renderActivePreview();
  }

  function updateHeaderSummary() {
    var badge = $('studioCurrentBadge');
    if (!badge) return;
    if (!activeSku) {
      badge.textContent = 'No item selected';
      return;
    }
    var summary = summarizeMedia({
      modelUrl: draft.modelUrl || (draft.modelFile ? 'pending' : ''),
      spinFrames: draft.spinFrames,
      anglePhotos: draft.anglePhotos
    });
    badge.textContent = activeSku + ' · ' + summary;
  }

  function switchTab(tab) {
    activeTab = tab;
    document.querySelectorAll('[data-studio-tab]').forEach(function (btn) {
      btn.setAttribute('aria-selected', String(btn.getAttribute('data-studio-tab') === tab));
    });
    document.querySelectorAll('[data-studio-pane]').forEach(function (pane) {
      pane.hidden = pane.getAttribute('data-studio-pane') !== tab;
    });
    renderActivePreview();
  }

  function renderAllStrips() {
    renderFrameStrip('studioSpinStrip', draft.spinFrames, 'spin');
    renderFrameStrip('studioAngleStrip', draft.anglePhotos, 'angle');
    var spinCount = $('studioSpinCount');
    if (spinCount) spinCount.textContent = draft.spinFrames.length + (draft.spinFrames.length === 1 ? ' frame' : ' frames');
    var angleCount = $('studioAngleCount');
    if (angleCount) angleCount.textContent = draft.anglePhotos.length + (draft.anglePhotos.length === 1 ? ' angle' : ' angles');
    updateHeaderSummary();
  }

  function renderFrameStrip(hostId, list, kind) {
    var host = $(hostId);
    if (!host) return;
    host.replaceChildren();
    if (!list.length) {
      var empty = make('div', 'empty-state', kind === 'spin'
        ? 'No 360° spin frames yet. Upload a turntable video above or send angle photos to spin.'
        : 'No extra angle photos yet. Upload multiple photos (Front, Back, Sides, Close-ups).');
      host.appendChild(empty);
      return;
    }

    list.forEach(function (frame, idx) {
      var card = make('div', 'studio-frame-card');
      var imgWrap = make('div', 'studio-frame-img');
      var img = make('img');
      img.src = frame.previewUrl || frame.url;
      img.alt = frame.label || ('Angle ' + (idx + 1));
      img.referrerPolicy = 'no-referrer';
      imgWrap.appendChild(img);

      var num = make('span', 'studio-frame-num', String(idx + 1));
      imgWrap.appendChild(num);

      var labelInput = make('input', 'studio-frame-label');
      labelInput.type = 'text';
      labelInput.value = frame.label || '';
      labelInput.placeholder = kind === 'spin' ? Math.round((idx / list.length) * 360) + '°' : 'Angle label';
      labelInput.addEventListener('input', function () {
        frame.label = labelInput.value;
      });

      var ctrls = make('div', 'studio-frame-ctrls');
      var leftBtn = make('button', 'ghost small', '←');
      leftBtn.type = 'button';
      leftBtn.title = 'Move left';
      leftBtn.disabled = idx === 0;
      leftBtn.addEventListener('click', function () {
        var tmp = list[idx - 1];
        list[idx - 1] = list[idx];
        list[idx] = tmp;
        renderAllStrips();
        renderActivePreview();
      });

      var rightBtn = make('button', 'ghost small', '→');
      rightBtn.type = 'button';
      rightBtn.title = 'Move right';
      rightBtn.disabled = idx === list.length - 1;
      rightBtn.addEventListener('click', function () {
        var tmp = list[idx + 1];
        list[idx + 1] = list[idx];
        list[idx] = tmp;
        renderAllStrips();
        renderActivePreview();
      });

      var delBtn = make('button', 'danger small', '×');
      delBtn.type = 'button';
      delBtn.title = 'Remove frame';
      delBtn.addEventListener('click', function () {
        var removed = list.splice(idx, 1)[0];
        if (removed && removed.previewUrl) {
          try { URL.revokeObjectURL(removed.previewUrl); } catch (e) {}
        }
        renderAllStrips();
        renderActivePreview();
      });

      ctrls.append(leftBtn, rightBtn, delBtn);
      if (kind === 'angle' && draft.spinFrames.length < 72) {
        var copyBtn = make('button', 'ghost small', '+Spin');
        copyBtn.type = 'button';
        copyBtn.title = 'Also add to 360° spin';
        copyBtn.addEventListener('click', function () {
          draft.spinFrames.push(Object.assign({}, frame, {
            blob: frame.blob || null,
            previewUrl: frame.blob ? URL.createObjectURL(frame.blob) : ''
          }));
          renderAllStrips();
          setStatus('Added "' + (frame.label || 'angle') + '" to the 360° spin sequence.', 'ok');
        });
        ctrls.appendChild(copyBtn);
      }

      card.append(imgWrap, labelInput, ctrls);
      host.appendChild(card);
    });
  }

  function renderActivePreview() {
    var box = $('studioPreview');
    if (!box) return;
    disposePreviews();

    var item = getItemBySku(activeSku);
    if (activeTab === 'model') {
      var modelSrc = draft.modelFile
        ? URL.createObjectURL(draft.modelFile)
        : draft.modelUrl;
      if (window.AsaegViewer3D) {
        modelPreviewHandle = window.AsaegViewer3D.mountModelViewer(box, {
          modelUrl: modelSrc || '',
          imageUrl: item ? item.image_url : '',
          autoRotate: false,
          item: item ? {
            id: item.sku,
            title: item.title,
            condition: item.condition,
            platform: item.platform,
            priceLabel: '$' + Number(item.price || 0).toFixed(2)
          } : { title: 'Preview' }
        });
      } else {
        box.replaceChildren(make('div', 'empty-state', '3D preview module loading...'));
      }
      return;
    }

    var previewFrames = draft.spinFrames.length
      ? draft.spinFrames
      : (draft.anglePhotos.length ? draft.anglePhotos : (item && item.image_url ? [{ url: item.image_url, label: 'Primary photo' }] : []));

    if (!previewFrames.length) {
      box.replaceChildren(make('div', 'empty-state', 'Upload a video, multi-angle photos, or a .glb 3D model to preview.'));
      return;
    }

    var normalized = previewFrames.map(function (f) {
      return { url: f.previewUrl || f.url, label: f.label || '' };
    });

    if (window.AsaegSpinViewer) {
      spinPreviewHandle = window.AsaegSpinViewer.mountSpinViewer(box, {
        frames: normalized,
        spinMode: draft.spinMode,
        title: item ? item.title : 'Preview',
        autoPlay: false
      });
    }
  }

  /* ---------- Video → 360° Frame Extractor (100% browser-side) ---------- */
  function setupVideoExtractor() {
    var input = $('studioVideoFile');
    var video = $('studioVideoEl');
    var startEl = $('studioTrimStart');
    var endEl = $('studioTrimEnd');
    var extractBtn = $('studioExtractBtn');
    if (!input || !video) return;

    input.addEventListener('change', function () {
      var file = input.files && input.files[0];
      if (!file) return;
      if (videoObjectUrl) {
        try { URL.revokeObjectURL(videoObjectUrl); } catch (e) {}
      }
      videoObjectUrl = URL.createObjectURL(file);
      video.src = videoObjectUrl;
      video.hidden = false;
      extractBtn.disabled = true;
      setStatus('Loading video metadata…', '');

      video.onloadedmetadata = function () {
        videoDuration = Number(video.duration) || 0;
        if (videoDuration <= 0.2) {
          setStatus('Video is too short to extract frames.', 'err');
          return;
        }
        startEl.max = videoDuration.toFixed(1);
        endEl.max = videoDuration.toFixed(1);
        startEl.value = '0';
        endEl.value = videoDuration.toFixed(1);
        updateTrimLabels();
        extractBtn.disabled = false;
        setStatus('Video ready (' + videoDuration.toFixed(1) + 's). Set trim range and click Extract frames.', 'ok');
      };
      video.onerror = function () {
        setStatus('Browser could not decode this video format. Try MP4 (H.264) or WebM.', 'err');
      };
    });

    function updateTrimLabels() {
      var s = Number(startEl.value) || 0;
      var e = Number(endEl.value) || videoDuration;
      if (e <= s + 0.2) {
        e = Math.min(videoDuration, s + 0.2);
        endEl.value = e.toFixed(1);
      }
      if ($('studioTrimStartVal')) $('studioTrimStartVal').textContent = s.toFixed(1) + 's';
      if ($('studioTrimEndVal')) $('studioTrimEndVal').textContent = e.toFixed(1) + 's';
    }
    startEl.addEventListener('input', updateTrimLabels);
    endEl.addEventListener('input', updateTrimLabels);

    extractBtn.addEventListener('click', function () {
      if (extracting || !videoDuration) return;
      extractVideoFrames(video);
    });
  }

  function seekVideo(video, time) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () {
        if (!done) { done = true; resolve(); }
      }, 2500);
      function onSeeked() {
        if (done) return;
        done = true;
        clearTimeout(timer);
        video.removeEventListener('seeked', onSeeked);
        video.removeEventListener('error', onErr);
        resolve();
      }
      function onErr() {
        if (done) return;
        done = true;
        clearTimeout(timer);
        video.removeEventListener('seeked', onSeeked);
        video.removeEventListener('error', onErr);
        reject(new Error('Failed seeking video frame.'));
      }
      video.addEventListener('seeked', onSeeked);
      video.addEventListener('error', onErr);
      video.currentTime = Math.max(0, Math.min(videoDuration - 0.02, time));
    });
  }

  async function extractVideoFrames(video) {
    extracting = true;
    var btn = $('studioExtractBtn');
    var bar = $('studioProgress');
    var fill = $('studioProgressFill');
    btn.disabled = true;
    bar.hidden = false;
    fill.style.width = '0%';

    var start = Number($('studioTrimStart').value) || 0;
    var end = Number($('studioTrimEnd').value) || videoDuration;
    var count = Math.max(6, Math.min(72, Number($('studioFrameCount').value) || 24));
    var maxDim = Number($('studioQuality').value) || 1200;
    var useWebp = supportsWebP();
    var mime = useWebp ? 'image/webp' : 'image/jpeg';
    var ext = useWebp ? 'webp' : 'jpg';
    var quality = useWebp ? 0.85 : 0.86;

    var vw = video.videoWidth || 1280;
    var vh = video.videoHeight || 720;
    var scale = Math.min(1, maxDim / Math.max(vw, vh));
    var cw = Math.max(64, Math.round(vw * scale));
    var ch = Math.max(64, Math.round(vh * scale));

    var canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    var ctx = canvas.getContext('2d', { alpha: false });

    try {
      var extracted = [];
      var span = Math.max(0.2, end - start);
      for (var i = 0; i < count; i++) {
        var t = start + (count === 1 ? 0 : (span * i) / (draft.spinMode === 'loop' ? count : Math.max(1, count - 1)));
        await seekVideo(video, t);
        ctx.drawImage(video, 0, 0, cw, ch);
        var blob = await canvasToBlob(canvas, mime, quality);
        var deg = Math.round((i / count) * 360);
        extracted.push({
          blob: blob,
          mime: mime,
          ext: ext,
          previewUrl: URL.createObjectURL(blob),
          label: deg + '°'
        });
        var pct = Math.round(((i + 1) / count) * 100);
        fill.style.width = pct + '%';
        setStatus('Extracting frame ' + (i + 1) + ' of ' + count + ' (' + cw + '×' + ch + ')…', '');
      }

      revokeDraftBlobs(draft.spinFrames);
      draft.spinFrames = extracted;
      renderAllStrips();
      renderActivePreview();
      setStatus('Extracted ' + extracted.length + ' crisp unedited frames. Drag the preview to test, then click Publish to storefront.', 'ok');
    } catch (err) {
      setStatus('Extraction error: ' + err.message, 'err');
    } finally {
      extracting = false;
      btn.disabled = false;
      setTimeout(function () { if (!publishing) bar.hidden = true; }, 600);
    }
  }

  /* ---------- Multi-Angle Photo Uploader ---------- */
  function compressPhotoFile(file, maxDim) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      var url = URL.createObjectURL(file);
      img.onload = function () {
        URL.revokeObjectURL(url);
        var scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        var cw = Math.max(1, Math.round(img.naturalWidth * scale));
        var ch = Math.max(1, Math.round(img.naturalHeight * scale));
        var canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        var ctx = canvas.getContext('2d', { alpha: false });
        ctx.drawImage(img, 0, 0, cw, ch);
        var useWebp = supportsWebP();
        var mime = useWebp ? 'image/webp' : 'image/jpeg';
        var ext = useWebp ? 'webp' : 'jpg';
        canvasToBlob(canvas, mime, 0.88).then(function (blob) {
          resolve({ blob: blob, mime: mime, ext: ext, previewUrl: URL.createObjectURL(blob) });
        }).catch(reject);
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('Could not read image ' + file.name));
      };
      img.src = url;
    });
  }

  function setupAngleUploader() {
    var input = $('studioAngleFiles');
    if (!input) return;
    input.addEventListener('change', async function () {
      var files = Array.from(input.files || []);
      if (!files.length) return;
      setStatus('Preparing ' + files.length + ' photo(s)…', '');
      try {
        for (var i = 0; i < files.length; i++) {
          var processed = await compressPhotoFile(files[i], 1600);
          var label = DEFAULT_LABELS[(draft.anglePhotos.length) % DEFAULT_LABELS.length] || ('Angle ' + (draft.anglePhotos.length + 1));
          draft.anglePhotos.push(Object.assign(processed, { label: label }));
        }
        renderAllStrips();
        renderActivePreview();
        setStatus('Added ' + files.length + ' angle photo(s). Reorder or label each angle, or click "+Spin" to include them in the turntable.', 'ok');
      } catch (err) {
        setStatus('Photo error: ' + err.message, 'err');
      } finally {
        input.value = '';
      }
    });

    var promoteBtn = $('studioPromoteAngles');
    if (promoteBtn) {
      promoteBtn.addEventListener('click', function () {
        if (!draft.anglePhotos.length) {
          setStatus('Upload angle photos first.', 'err');
          return;
        }
        revokeDraftBlobs(draft.spinFrames);
        draft.spinFrames = draft.anglePhotos.map(function (f) {
          return Object.assign({}, f, {
            blob: f.blob || null,
            previewUrl: f.blob ? URL.createObjectURL(f.blob) : ''
          });
        });
        draft.spinMode = draft.spinFrames.length >= 6 ? 'loop' : 'pendulum';
        if ($('studioSpinMode')) $('studioSpinMode').value = draft.spinMode;
        renderAllStrips();
        renderActivePreview();
        setStatus('All ' + draft.spinFrames.length + ' angles copied to the 360° turntable. Click Publish to storefront to save.', 'ok');
      });
    }
  }

  /* ---------- 3D Model (.glb / .gltf) Uploader ---------- */
  function setupModelUploader() {
    var fileInput = $('studioModelFile');
    var urlInput = $('studioModelUrl');
    var clearBtn = $('studioClearModel');

    if (fileInput) {
      fileInput.addEventListener('change', function () {
        var file = fileInput.files && fileInput.files[0];
        if (!file) return;
        var ext = (file.name.split('.').pop() || '').toLowerCase();
        if (ext !== 'glb' && ext !== 'gltf') {
          setStatus('Please select a .glb or .gltf 3D model file.', 'err');
          fileInput.value = '';
          return;
        }
        draft.modelFile = file;
        updateHeaderSummary();
        setStatus('Loaded "' + file.name + '" (' + (file.size / (1024 * 1024)).toFixed(2) + ' MB). Previewing in 3D studio…', 'ok');
        renderActivePreview();
      });
    }

    if (urlInput) {
      urlInput.addEventListener('input', function () {
        draft.modelUrl = urlInput.value.trim();
        if (draft.modelUrl) draft.modelFile = null;
        updateHeaderSummary();
      });
      urlInput.addEventListener('change', renderActivePreview);
    }

    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        draft.modelUrl = '';
        draft.modelFile = null;
        if (urlInput) urlInput.value = '';
        if (fileInput) fileInput.value = '';
        updateHeaderSummary();
        renderActivePreview();
        setStatus('3D model cleared from draft. Click Publish to storefront to save.', '');
      });
    }
  }

  /* ---------- Publish to Supabase Storage & Store Settings ---------- */
  async function publishDraft() {
    if (publishing || extracting || !api) return;
    if (!activeSku) {
      setStatus('Select an inventory item first.', 'err');
      return;
    }

    publishing = true;
    var pubBtn = $('studioPublishBtn');
    var bar = $('studioProgress');
    var fill = $('studioProgressFill');
    pubBtn.disabled = true;
    bar.hidden = false;
    fill.style.width = '5%';

    var sb = api.getClient();
    var bucket = api.getBucket();
    var skuSlug = safeSegment(activeSku);
    var stamp = Date.now();

    try {
      var uploadsNeeded =
        (draft.modelFile ? 1 : 0) +
        draft.spinFrames.filter(function (f) { return Boolean(f.blob); }).length +
        draft.anglePhotos.filter(function (f) { return Boolean(f.blob); }).length;
      var uploaded = 0;

      function bumpProgress(msg) {
        uploaded++;
        var pct = uploadsNeeded ? Math.min(95, Math.round((uploaded / uploadsNeeded) * 95)) : 90;
        fill.style.width = pct + '%';
        setStatus(msg + ' (' + uploaded + '/' + uploadsNeeded + ')…', '');
      }

      // 1. Upload .glb/.gltf model if queued
      var finalModelUrl = draft.modelUrl.trim();
      if (draft.modelFile) {
        var ext = (draft.modelFile.name.split('.').pop() || 'glb').toLowerCase();
        var modelPath = 'models/' + skuSlug + '-' + stamp + '.' + ext;
        var mRes = await sb.storage.from(bucket).upload(modelPath, draft.modelFile, {
          cacheControl: '86400',
          upsert: false,
          contentType: ext === 'glb' ? 'model/gltf-binary' : 'model/gltf+json'
        });
        if (mRes.error) throw mRes.error;
        finalModelUrl = sb.storage.from(bucket).getPublicUrl(modelPath).data.publicUrl;
        bumpProgress('Uploaded 3D model');
      }

      // 2. Upload spin frames
      var finalSpin = [];
      for (var i = 0; i < draft.spinFrames.length; i++) {
        var sf = draft.spinFrames[i];
        if (sf.blob) {
          var sPath = 'spins/' + skuSlug + '-' + stamp + '/f' + String(i).padStart(3, '0') + '.' + (sf.ext || 'jpg');
          var sRes = await sb.storage.from(bucket).upload(sPath, sf.blob, {
            cacheControl: '86400',
            upsert: false,
            contentType: sf.mime || 'image/jpeg'
          });
          if (sRes.error) throw sRes.error;
          finalSpin.push({
            url: sb.storage.from(bucket).getPublicUrl(sPath).data.publicUrl,
            label: sf.label || ''
          });
          bumpProgress('Uploading spin frames');
        } else if (sf.url) {
          finalSpin.push({ url: sf.url, label: sf.label || '' });
        }
      }

      // 3. Upload angle photos
      var finalAngles = [];
      for (var j = 0; j < draft.anglePhotos.length; j++) {
        var af = draft.anglePhotos[j];
        if (af.blob) {
          var aPath = 'angles/' + skuSlug + '-' + stamp + '/a' + String(j).padStart(2, '0') + '.' + (af.ext || 'jpg');
          var aRes = await sb.storage.from(bucket).upload(aPath, af.blob, {
            cacheControl: '86400',
            upsert: false,
            contentType: af.mime || 'image/jpeg'
          });
          if (aRes.error) throw aRes.error;
          finalAngles.push({
            url: sb.storage.from(bucket).getPublicUrl(aPath).data.publicUrl,
            label: af.label || ''
          });
          bumpProgress('Uploading angle photos');
        } else if (af.url) {
          finalAngles.push({ url: af.url, label: af.label || '' });
        }
      }

      // 4. Persist metadata into store_settings.settings.productMedia[sku]
      var nextMap = Object.assign({}, api.getMediaMap());
      if (finalModelUrl || finalSpin.length || finalAngles.length) {
        nextMap[activeSku] = {
          modelUrl: finalModelUrl || '',
          spinFrames: finalSpin,
          anglePhotos: finalAngles,
          spinMode: draft.spinMode === 'pendulum' ? 'pendulum' : 'loop',
          updatedAt: new Date().toISOString()
        };
      } else {
        delete nextMap[activeSku];
      }

      fill.style.width = '98%';
      setStatus('Saving to live storefront…', '');
      var saveRes = await api.saveMediaMap(nextMap);
      if (saveRes.error) throw saveRes.error;

      fill.style.width = '100%';
      loadSku(activeSku);
      refreshSkuList(activeSku);
      setStatus('Published 3D & multi-angle view for ' + activeSku + '. Live on the storefront immediately.', 'ok');
    } catch (err) {
      setStatus('Publish failed: ' + (err && err.message ? err.message : 'Check Supabase Storage permissions.'), 'err');
    } finally {
      publishing = false;
      pubBtn.disabled = false;
      setTimeout(function () { bar.hidden = true; }, 700);
    }
  }

  function setupRemoveAll() {
    var btn = $('studioRemoveBtn');
    if (!btn) return;
    btn.addEventListener('click', async function () {
      if (!activeSku || !api) return;
      if (!removeArmed) {
        removeArmed = true;
        btn.textContent = 'Confirm remove?';
        btn.classList.add('armed');
        removeTimer = setTimeout(function () {
          removeArmed = false;
          btn.textContent = 'Remove 3D / Angles';
          btn.classList.remove('armed');
        }, 4000);
        return;
      }
      clearTimeout(removeTimer);
      removeArmed = false;
      btn.textContent = 'Remove 3D / Angles';
      btn.classList.remove('armed');

      var nextMap = Object.assign({}, api.getMediaMap());
      delete nextMap[activeSku];
      var res = await api.saveMediaMap(nextMap);
      if (res.error) setStatus('Remove failed: ' + res.error.message, 'err');
      else {
        loadSku(activeSku);
        refreshSkuList(activeSku);
        setStatus('Removed 3D / multi-angle media for ' + activeSku + '.', 'ok');
      }
    });
  }

  function init(bridge) {
    api = bridge;
    var sel = $('studioSkuSelect');
    if (!sel) return;

    sel.addEventListener('change', function () {
      loadSku(sel.value);
    });
    if ($('studioSpinMode')) {
      $('studioSpinMode').addEventListener('change', function () {
        draft.spinMode = $('studioSpinMode').value === 'pendulum' ? 'pendulum' : 'loop';
        renderActivePreview();
      });
    }
    document.querySelectorAll('[data-studio-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        switchTab(btn.getAttribute('data-studio-tab'));
      });
    });

    if ($('studioClearSpin')) {
      $('studioClearSpin').addEventListener('click', function () {
        revokeDraftBlobs(draft.spinFrames);
        draft.spinFrames = [];
        renderAllStrips();
        renderActivePreview();
      });
    }

    if ($('studioPublishBtn')) {
      $('studioPublishBtn').addEventListener('click', publishDraft);
    }

    setupVideoExtractor();
    setupAngleUploader();
    setupModelUploader();
    setupRemoveAll();
    refreshSkuList();
  }

  window.AsaegStudioBuilder = {
    init: init,
    refresh: refreshSkuList,
    openSku: function (sku) {
      refreshSkuList(sku);
      loadSku(sku);
      var sec = document.getElementById('studio3d');
      if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
    summarizeMedia: summarizeMedia
  };
})();
