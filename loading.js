/* 网页版加载进度：资料加载 + 规划原文 */
(function(){
  'use strict';
  if(window.__xwwLoadProgress) return;
  window.__xwwLoadProgress = true;

  function addStyle(){
    if(document.getElementById('xww-load-style')) return;
    var st = document.createElement('style');
    st.id = 'xww-load-style';
    st.textContent =
      '#xwwLoadBox{position:fixed;left:50%;top:calc(env(safe-area-inset-top,0px) + 8px);transform:translateX(-50%);z-index:10000;width:min(76vw,300px);padding:7px 11px 8px;border-radius:14px;background:rgba(17,21,28,.96);border:1px solid rgba(255,255,255,.12);box-shadow:0 6px 22px rgba(0,0,0,.35);color:#d9dfe8;font:11px/1.35 -apple-system,"Noto Sans CJK SC","PingFang SC",sans-serif;pointer-events:none;display:none;opacity:0;transition:opacity .18s}' +
      '#xwwLoadBox.on{display:block;opacity:1}' +
      '#xwwLoadBox .xt{display:flex;justify-content:space-between;gap:8px;margin-bottom:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '#xwwLoadBox .xt b{font-weight:500;color:#e6ecf4}' +
      '#xwwLoadBox .xt em{font-style:normal;color:#9ba5b3;font-variant-numeric:tabular-nums}' +
      '#xwwLoadBox .xk{height:4px;border-radius:999px;background:rgba(255,255,255,.1);overflow:hidden}' +
      '#xwwLoadBox .xk i{display:block;height:100%;width:0;border-radius:999px;background:var(--acc,#5aa9ff);transition:width .25s ease}' +
      '.xww-planload{padding:22px 4px 10px;color:#d9dfe8;font-size:13px;line-height:1.7}' +
      '.xww-planload .xk{height:6px;border-radius:999px;background:rgba(255,255,255,.1);overflow:hidden;margin-top:9px}' +
      '.xww-planload .xk i{display:block;height:100%;width:0;border-radius:999px;background:var(--acc,#5aa9ff);transition:width .25s}' +
      '.xww-planload .xp{font-size:11px;color:#8b95a7;margin-top:7px}';
    document.head.appendChild(st);
  }

  function bar(){
    addStyle();
    var el = document.getElementById('xwwLoadBox');
    if(el) return el;
    if(!document.body) return null;
    el = document.createElement('div');
    el.id = 'xwwLoadBox';
    el.setAttribute('role','progressbar');
    el.innerHTML = '<div class="xt"><b id="xwwLoadT">正在加载资料</b><em id="xwwLoadN"></em></div><div class="xk"><i id="xwwLoadI"></i></div>';
    document.body.appendChild(el);
    return el;
  }

  function state(){
    var st = window.__DATASTATE;
    if(!st || !st.total) return null;
    var failed = (st.failed || []).length;
    var loaded = Number(st.loaded) || 0;
    return { total:Number(st.total), loaded:loaded, failed:failed, done:Math.min(Number(st.total), loaded + failed) };
  }

  var shownAt = 0, hideTimer = 0;
  function paint(){
    var el = bar(); if(!el) return;
    var s = state();
    if(!s || s.done >= s.total){
      if(el.classList.contains('on')){
        if(hideTimer) clearTimeout(hideTimer);
        hideTimer = setTimeout(function(){
          el.classList.remove('on');
          setTimeout(function(){ if(!el.classList.contains('on')) el.style.display='none'; }, 220);
        }, 450);
      }
      return;
    }
    if(hideTimer){ clearTimeout(hideTimer); hideTimer = 0; }
    var now = Date.now();
    if(!shownAt) shownAt = now;
    if(!el.classList.contains('on') && now - shownAt < 220) return;
    if(el.style.display === 'none' || !el.classList.contains('on')){
      el.style.display = 'block';
      el.classList.add('on');
      shownAt = now;
    }
    var pct = Math.max(0, Math.min(100, Math.round(s.done / s.total * 100)));
    var fill = document.getElementById('xwwLoadI');
    var num = document.getElementById('xwwLoadN');
    var txt = document.getElementById('xwwLoadT');
    if(fill) fill.style.width = pct + '%';
    if(num) num.textContent = s.done + '/' + s.total;
    if(txt) txt.textContent = s.failed ? '正在加载资料（有失败）' : '正在加载资料';
  }
  setInterval(paint, 200);
  paint();

  /* 规划原文还没加载完时，点「看原文」直接打开原文页并显示进度，资料到了自动显示。 */
  var planTimer = 0, planAnchor = '';
  function planLoading(){
    return '<div class="xww-planload" id="xwwPlanLoad"><div id="xwwPlanLoadT">原文还在加载，马上就好…</div>' +
      '<div class="xk"><i id="xwwPlanLoadI"></i></div><div class="xp" id="xwwPlanLoadN"></div></div>';
  }
  function startPlanLoad(anchor){
    planAnchor = anchor || '';
    var sheet = document.getElementById('sheetPlanText');
    var body = document.getElementById('planTextBody');
    if(!sheet || !body) return;
    if(!sheet.classList.contains('on') || !document.getElementById('xwwPlanLoad')){
      body.innerHTML = planLoading();
      try{ if(typeof sheetOpen === 'function') sheetOpen('sheetPlanText'); }catch(e){}
    }
    try{ if(typeof window.__loadData === 'function') window.__loadData('plantext.js', 0, true); }catch(e){}
    var start = Date.now();
    if(planTimer) clearInterval(planTimer);
    planTimer = setInterval(function(){
      var sh = document.getElementById('sheetPlanText');
      if(!sh || !sh.classList.contains('on')){ clearInterval(planTimer); planTimer = 0; return; }
      if(window.__PLANTEXT__){
        clearInterval(planTimer); planTimer = 0;
        try{ if(typeof window.showPlanTextAt === 'function') window.showPlanTextAt(planAnchor); }catch(e){}
        return;
      }
      var s = state();
      var fill = document.getElementById('xwwPlanLoadI');
      var num = document.getElementById('xwwPlanLoadN');
      var txt = document.getElementById('xwwPlanLoadT');
      if(s && fill){
        var pct = Math.max(0, Math.min(100, Math.round(s.done / s.total * 100)));
        fill.style.width = pct + '%';
        if(num) num.textContent = s.done + '/' + s.total + ' 份资料';
        if(txt) txt.textContent = s.failed ? '有些资料加载失败，仍在等待…' : '原文还在加载，马上就好…';
      }
      if(Date.now() - start > 45000 && txt){
        txt.textContent = '原文还没加载好，请检查网络后再点一次';
      }
    }, 200);
  }
  document.addEventListener('click', function(ev){
    var t = ev.target;
    var btn = t && t.closest ? t.closest('#mapToText,[data-mmat]') : null;
    if(!btn || window.__PLANTEXT__) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    startPlanLoad(btn.getAttribute('data-mmat') || '');
  }, true);
  document.addEventListener('click', function(ev){
    var t = ev.target;
    if(t && t.closest && (t.closest('#closePlanText') || t.closest('#sheetPlanText .xclose'))){
      if(planTimer){ clearInterval(planTimer); planTimer = 0; }
    }
  }, true);

  /* 规划导图打开后如果资料才回来，自动把占位换成内容。 */
  setInterval(function(){
    var sh = document.getElementById('sheetPlanMap');
    var body = document.getElementById('planMapBody');
    if(!sh || !body || !sh.classList.contains('on')) return;
    if(!/导图还在加载/.test(body.textContent || '')) return;
    try{ if(typeof window.renderPlanMap === 'function') window.renderPlanMap(); }catch(e){}
  }, 300);

  /* bili.js 若被旧缓存拦成失败，再单独取一次（有原生桥的 App 不会走到网页版这里）。 */
  setTimeout(function(){
    try{
      if(!document.getElementById('btnMapHome') && !window.__biliLoaded){
        var s = document.createElement('script');
        s.src = 'bili.js?retry=' + Date.now();
        document.head.appendChild(s);
      }
    }catch(e){}
  }, 5000);
})();
