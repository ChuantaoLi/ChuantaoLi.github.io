// 全站共用一个原图查看器，切换页面和刷新动态内容时继续使用同一套事件。
(() => {
  'use strict';

  // 查看器放在PJAX替换范围之外，避免切换页面后重复创建。
  if (document.querySelector('dialog.image-viewer') || !window.HTMLDialogElement?.prototype.showModal) return;
  const Dialog = document.createElement('dialog');
  Dialog.className = 'image-viewer';
  Dialog.setAttribute('aria-label', '原图查看器');
  Dialog.innerHTML = `
    <div class="image-viewer-toolbar" role="group" aria-label="图片操作">
      <output class="image-viewer-scale" aria-label="当前缩放比例">100%</output>
      <button type="button" data-action="out" aria-label="缩小" title="缩小（−）">−</button>
      <button type="button" data-action="in" aria-label="放大" title="放大（+）">+</button>
      <button type="button" data-action="fit" title="适应窗口（0）">适应窗口</button>
      <button type="button" data-action="actual" title="原始尺寸（1）">1:1</button>
      <button type="button" data-action="retry" hidden>重试原图</button>
      <button type="button" data-action="close" aria-label="关闭原图" title="关闭（Esc）">×</button>
    </div>
    <div class="image-viewer-stage"></div>
    <p class="image-viewer-status" role="status" aria-live="polite"></p>
    <p class="image-viewer-help">滚轮缩放 · 拖动查看 · 双击切换原始尺寸 · Esc 关闭</p>`;
  document.body.appendChild(Dialog);

  const Stage = Dialog.querySelector('.image-viewer-stage');
  const Percentage = Dialog.querySelector('.image-viewer-scale');
  const Status = Dialog.querySelector('.image-viewer-status');
  const Retry = Dialog.querySelector('[data-action="retry"]');
  const Close_Button = Dialog.querySelector('[data-action="close"]');
  const Controls = Dialog.querySelectorAll('[data-action="in"], [data-action="out"], [data-action="fit"], [data-action="actual"]');
  let Viewer_Image;
  let Original_Image;
  let Trigger;
  let Original_Address;
  let Session = 0;
  let Width = 0;
  let Height = 0;
  let Scale = 1;
  let Fit_Scale = 1;
  let Offset_X = 0;
  let Offset_Y = 0;
  let Drag;
  let Previous_Overflow;

  // 计算图片完整放进窗口时的缩放比例，不放大原本较小的图片。
  function Measure() {
    Fit_Scale = Math.min(Math.max(1, Stage.clientWidth - 24) / Width, Math.max(1, Stage.clientHeight - 24) / Height, 1);
  }

  // 限制拖动边界，并同步缩放比例和按钮的可用状态。
  function Render() {
    if (!Width) return;
    const Limit_X = Math.max(0, (Width * Scale - Stage.clientWidth) / 2);
    const Limit_Y = Math.max(0, (Height * Scale - Stage.clientHeight) / 2);
    Offset_X = Math.max(-Limit_X, Math.min(Limit_X, Offset_X));
    Offset_Y = Math.max(-Limit_Y, Math.min(Limit_Y, Offset_Y));
    Viewer_Image.style.transform = `translate(-50%, -50%) translate(${Offset_X}px, ${Offset_Y}px) scale(${Scale})`;
    Stage.classList.toggle('is-zoomed', Scale > Fit_Scale + 0.001);
    Percentage.textContent = `${Math.round(Scale * 100)}%`;
    Controls.forEach(Button => { Button.disabled = false; });
    Dialog.querySelector('[data-action="out"]').disabled = Scale <= Fit_Scale + 0.001;
    Dialog.querySelector('[data-action="in"]').disabled = Scale >= 4;
  }

  // 恢复居中展示。
  function Fit() {
    if (!Width) return;
    Measure();
    Scale = Fit_Scale;
    Offset_X = Offset_Y = 0;
    Render();
  }

  // 以指针位置或窗口中心为基准调整缩放。
  function Zoom(Next_Scale, Client_X, Client_Y) {
    if (!Width) return;
    Next_Scale = Math.max(Fit_Scale, Math.min(4, Next_Scale));
    const Rect = Stage.getBoundingClientRect();
    const Point_X = Client_X === undefined ? 0 : Client_X - Rect.left - Rect.width / 2;
    const Point_Y = Client_Y === undefined ? 0 : Client_Y - Rect.top - Rect.height / 2;
    Offset_X = Point_X - (Point_X - Offset_X) * Next_Scale / Scale;
    Offset_Y = Point_Y - (Point_Y - Offset_Y) * Next_Scale / Scale;
    Scale = Next_Scale;
    Render();
  }

  // 直接展示已加载的图片，避免再次设置地址时重复请求原图。
  function Display_Image(Loaded_Image) {
    const Old_Width = Width;
    const Was_Fit = !Width || Math.abs(Scale - Fit_Scale) < 0.001;
    Width = Loaded_Image.naturalWidth;
    Height = Loaded_Image.naturalHeight;
    Loaded_Image.alt = Viewer_Image.alt;
    Loaded_Image.draggable = false;
    Viewer_Image = Loaded_Image;
    Viewer_Image.width = Width;
    Viewer_Image.height = Height;
    Stage.replaceChildren(Viewer_Image);
    if (!Retry.hidden) Status.textContent = '原图加载失败，当前显示预览图。';
    Measure();
    if (Was_Fit) {
      Fit();
    } else {
      // 读者已缩放预览图时，切换到原图仍保留当前查看范围。
      Scale = Math.max(Fit_Scale, Math.min(4, Scale * Old_Width / Width));
      Render();
    }
  }

  // 独立加载原图，失败时保留预览，重试和关闭后忽略过期回调。
  function Load_Original() {
    const Current_Session = Session;
    if (Original_Image) {
      Original_Image.onload = Original_Image.onerror = null;
      Original_Image.removeAttribute('src');
    }
    Original_Image = new Image();
    Status.textContent = '正在加载原图…';
    Status.hidden = false;
    Retry.hidden = true;
    Original_Image.onload = () => {
      if (!Dialog.open || Session !== Current_Session) return;
      Viewer_Image.onload = null;
      Display_Image(Original_Image);
      Status.hidden = true;
    };
    Original_Image.onerror = () => {
      if (!Dialog.open || Session !== Current_Session) return;
      Status.textContent = Width ? '原图加载失败，当前显示预览图。' : '图片加载失败，请重试。';
      Retry.hidden = false;
    };
    // 通过图片请求加载OSS资源，避免直接跳转触发文件下载。
    Original_Image.src = Original_Address;
  }

  // 优先识别明确的原图地址，普通网页链接不能作为图片加载。
  function Resolve_Original(Thumbnail) {
    const Link = Thumbnail.closest('a[href]');
    const Image_Link = Link && (Link.matches('.life-photo-original') ||
      /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i.test(Link.pathname));
    const Source = Thumbnail.dataset.originalSrc || Thumbnail.dataset.original ||
      (Image_Link && Link.href) || Thumbnail.dataset.src || Thumbnail.src || Thumbnail.currentSrc;
    if (!Source) return;
    try {
      return new URL(Source, document.baseURI).href;
    } catch {
      return Thumbnail.currentSrc || Thumbnail.src;
    }
  }

  // 在原图就绪前展示当前命中的预览图，只有单一地址时只加载一次。
  function Open_Viewer(Thumbnail, Original_Url) {
    // 快速切换图片时，上一轮的close事件可能还在等待派发。
    if (Trigger) Reset_Viewer();
    Trigger = Thumbnail.closest('a[href], button') || Thumbnail;
    Original_Address = Original_Url;
    Session++;
    Width = Height = 0;
    Offset_X = Offset_Y = 0;
    Drag = null;
    Stage.classList.remove('is-dragging', 'is-zoomed');
    Controls.forEach(Button => { Button.disabled = true; });
    Percentage.textContent = '—';
    Viewer_Image = new Image();
    Viewer_Image.alt = Thumbnail.alt || '原图';
    Previous_Overflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    Dialog.showModal();
    Close_Button.focus({ preventScroll: true });
    const Preview_Url = Thumbnail.currentSrc || Thumbnail.src;
    if (Preview_Url && Preview_Url !== Original_Address) {
      Viewer_Image.onload = () => {
        if (Dialog.open && !Width) Display_Image(Viewer_Image);
      };
      Viewer_Image.src = Preview_Url;
    }
    Load_Original();
  }

  // 释放本次查看的图像，恢复页面滚动和打开前的焦点。
  function Reset_Viewer() {
    Session++;
    if (Original_Image) {
      Original_Image.onload = Original_Image.onerror = null;
      Original_Image.removeAttribute('src');
      Original_Image = null;
    }
    Viewer_Image.onload = null;
    Viewer_Image = null;
    Stage.replaceChildren();
    Drag = null;
    document.documentElement.style.overflow = Previous_Overflow;
    if (Trigger && Trigger.isConnected) Trigger.focus({ preventScroll: true });
    Trigger = null;
  }

  Dialog.addEventListener('close', () => {
    if (!Dialog.open && Trigger) Reset_Viewer();
  });

  // 工具栏统一处理缩放、重试和关闭。
  Dialog.querySelector('.image-viewer-toolbar').addEventListener('click', Event => {
    const Button = Event.target.closest('button');
    if (!Button) return;
    switch (Button.dataset.action) {
      case 'close': Dialog.close(); break;
      case 'fit': Fit(); break;
      case 'actual': Zoom(1); break;
      case 'in': Zoom(Scale * 1.25); break;
      case 'out': Zoom(Scale / 1.25); break;
      case 'retry': Load_Original(); break;
    }
  });

  // 根据滚轮单位换算滚动量，避免每次缩放幅度过大。
  Stage.addEventListener('wheel', Event => {
    Event.preventDefault();
    const Delta = Event.deltaY * (Event.deltaMode === 1 ? 16 : Event.deltaMode === 2 ? Stage.clientHeight : 1);
    Zoom(Scale * Math.exp(-Math.max(-120, Math.min(120, Delta)) * 0.002), Event.clientX, Event.clientY);
  }, { passive: false });

  // 双击图片在放大和适应窗口之间切换。
  Stage.addEventListener('dblclick', Event => {
    if (Event.target !== Viewer_Image) return;
    if (Math.abs(Scale - Fit_Scale) < 0.001) Zoom(Math.max(1, Fit_Scale * 2), Event.clientX, Event.clientY);
    else Fit();
  });

  // 捕获指针，记录拖动起点和图片初始位置。
  Stage.addEventListener('pointerdown', Event => {
    if (Event.button !== 0 || Drag) return;
    Drag = {
      id: Event.pointerId,
      startX: Event.clientX,
      startY: Event.clientY,
      x: Offset_X,
      y: Offset_Y,
      background: Event.target === Stage,
      target: Event.target
    };
    Drag.target.setPointerCapture(Event.pointerId);
    if (!Drag.background && Width) Stage.classList.add('is-dragging');
    Event.preventDefault();
  });

  // 只响应当前拖动的指针。
  Stage.addEventListener('pointermove', Event => {
    if (!Drag || Drag.id !== Event.pointerId || Drag.background) return;
    Offset_X = Drag.x + Event.clientX - Drag.startX;
    Offset_Y = Drag.y + Event.clientY - Drag.startY;
    Render();
  });

  // 结束拖动，单击空白区域则关闭查看器。
  Stage.addEventListener('pointerup', Event => {
    if (!Drag || Drag.id !== Event.pointerId) return;
    const Should_Close = Drag.background && Math.hypot(Event.clientX - Drag.startX, Event.clientY - Drag.startY) < 5;
    const Target = Drag.target;
    Drag = null;
    Stage.classList.remove('is-dragging');
    if (Target.hasPointerCapture(Event.pointerId)) Target.releasePointerCapture(Event.pointerId);
    if (Should_Close) Dialog.close();
  });

  // 指针被系统中断时清除拖动状态。
  Stage.addEventListener('lostpointercapture', () => {
    Drag = null;
    Stage.classList.remove('is-dragging');
  });

  // 在可用的按钮之间移动焦点，支持键盘缩放和复位。
  Dialog.addEventListener('keydown', Event => {
    if (Event.key === 'Tab') {
      const Buttons = Array.from(Dialog.querySelectorAll('button')).filter(Button => !Button.disabled && !Button.hidden);
      const First = Buttons[0];
      const Last = Buttons[Buttons.length - 1];
      if (Event.shiftKey && document.activeElement === First) {
        Event.preventDefault();
        Last.focus();
      } else if (!Event.shiftKey && document.activeElement === Last) {
        Event.preventDefault();
        First.focus();
      }
      return;
    }
    if (Event.ctrlKey || Event.metaKey || Event.altKey) return;
    if (Event.key === '+' || Event.key === '=') Zoom(Scale * 1.25);
    else if (Event.key === '-') Zoom(Scale / 1.25);
    else if (Event.key === '0') Fit();
    else if (Event.key === '1') Zoom(1);
    else return;
    Event.preventDefault();
  });

  // 窗口尺寸变化后保留原来的缩放模式。
  window.addEventListener('resize', () => {
    if (!Dialog.open || !Width) return;
    const Was_Fit = Math.abs(Scale - Fit_Scale) < 0.001;
    Measure();
    if (Was_Fit) Fit();
    else Zoom(Scale);
  });

  // 首页电影卡片保留豆瓣跳转，头像、代码示例和查看器自身不参与预览。
  const Excluded_Images = '.douban-recent-cover, .site-author-image, .image-viewer, pre, code, [contenteditable="true"]';

  // 普通图片也可通过键盘打开，原生链接和按钮沿用已有的焦点顺序。
  function Enable_Keyboard(Thumbnail) {
    if (!(Thumbnail instanceof HTMLImageElement) ||
        Thumbnail.closest(Excluded_Images) || Thumbnail.closest('a[href], button') ||
        Thumbnail.hasAttribute('tabindex') || Thumbnail.hasAttribute('role')) return;
    Thumbnail.tabIndex = 0;
    Thumbnail.setAttribute('role', 'button');
    Thumbnail.setAttribute('aria-haspopup', 'dialog');
    Thumbnail.setAttribute('aria-label', Thumbnail.alt ? `${Thumbnail.alt}，查看原图` : '查看原图');
  }

  // 在捕获阶段接管图片点击，保留修饰键、外部链接文字及查看器内部操作。
  function Handle_Activation(Event) {
    if (Dialog.open || Event.defaultPrevented || Event.ctrlKey || Event.metaKey || Event.shiftKey || Event.altKey) return;
    const Target = Event.target;
    if (!(Target instanceof Element)) return;
    if (Event.type === 'keydown') {
      if (!['Enter', ' '].includes(Event.key) || !Target.matches('img[aria-haspopup="dialog"]')) return;
    } else if (Event.button !== 0) return;
    const Thumbnail = Target.matches('img') ? Target : Target.closest('a.life-photo-original')?.querySelector('img');
    if (!Thumbnail || Thumbnail.closest(Excluded_Images)) return;
    const Original_Url = Resolve_Original(Thumbnail);
    if (!Original_Url) return;
    Event.preventDefault();
    Event.stopPropagation();
    Open_Viewer(Thumbnail, Original_Url);
  }

  // 委托监听也覆盖PJAX和动态列表后插入的图片，无需每次切页重新绑定。
  window.addEventListener('pjax:send', () => { if (Dialog.open) Dialog.close(); });
  document.querySelectorAll('img').forEach(Enable_Keyboard);
  document.addEventListener('load', Event => Enable_Keyboard(Event.target), true);
  document.addEventListener('click', Handle_Activation, true);
  document.addEventListener('keydown', Handle_Activation, true);
})();
