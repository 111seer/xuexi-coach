/* =========================================================================
   B站纯净学习（学习教练·开发版）
   只保留：搜索、筛选、选课（待看）、播放、章节、关键词/导图、字幕/文字稿导出
   不展示推荐流、评论、弹幕广告；参考 Bilight 的“只留搜索与选择”思路。
   网络：APK 用原生桥 window.Bili；本地 server.py 用 /api/bili；静态网页无后台时给出提示。
   ========================================================================= */
(function(){
  'use strict';
  if(window.__biliLoaded) return;
  window.__biliLoaded = true;

  /* ---------------- 网络 ----------------
     window.Bili.get(url, cb) -> 原生异步回调 window.__biliNet(cb, status, body)
     本地服务器：GET /api/bili?url=... 返回原文
     二者都没有：直接报错（浏览器 CORS 会拦，B站接口不允许从任意网页直连） */
  var STANDALONE = (typeof STANDALONE !== 'undefined') ? STANDALONE :
    (location.protocol==='file:' || location.protocol==='content:' ||
     /github\.io$|netlify\.app$|vercel\.app$/.test(location.hostname) ||
     (location.port==='' && location.hostname!=='localhost'));
  var NET = {}, NETSEQ = 0;
  function biliGet(url, timeoutMs){
    return new Promise(function(resolve,reject){
      var id = 'bl' + (++NETSEQ);
      var done = false, timer = null;
      function finish(ok, val){
        if(done) return;
        done = true;
        if(timer) clearTimeout(timer);
        delete NET[id];
        if(ok) resolve(val); else reject(val);
      }
      NET[id] = { resolve: function(v){ finish(true, v); }, reject: function(e){ finish(false, e); } };
      timer = setTimeout(function(){ finish(false, new Error('请求超时，稍后再试')); }, timeoutMs || 30000);
      try{
        if(window.Bili && typeof window.Bili.get === 'function'){
          window.Bili.get(url, id);
        }else if(!STANDALONE){
          fetch('/api/bili?url=' + encodeURIComponent(url), {cache:'no-store'})
            .then(function(r){ if(!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
            .then(function(t){ finish(true, t); })
            .catch(function(e){ finish(false, new Error('网络错误：' + (e.message || e))); });
        }else{
          finish(false, new Error('联网功能需要在 App 里使用（或通过 server.py 打开）'));
        }
      }catch(e){ finish(false, new Error(String(e.message || e))); }
    });
  }
  window.__biliNet = function(id, status, body){
    var p = NET[id]; if(!p) return;
    if(status >= 200 && status < 400) p.resolve(body || '');
    else p.reject(new Error(String(body || ('HTTP ' + status)).slice(0, 240)));
  };
  /* ---------------- m4s 分段：Range 改走 URL 参数 ----------------
     Android WebView 给 shouldInterceptRequest 的响应再套一次 Range 偏移，
     直接回 206 或 200 都会被截空（bytes=935-… 读不出来）。这里把 dash.js 的
     Range: bytes=s-e 改写成 URL 参数 __xwr=s-e 并去掉 Range 头，由原生拦截按
     URL 参数取这一段，以普通 200 原样返回。 */
  var XW_RANGE_HOSTS = ['.bilivideo.com', '.bilivideo.cn', '.mountaintoys.cn'];
  function xwIsM4s(u){
    try{
      var x = new URL(u, location.href);
      if(x.protocol !== 'https:') return false;
      var h = x.hostname.toLowerCase(), ok = false;
      for(var i = 0; i < XW_RANGE_HOSTS.length; i++){
        var sfx = XW_RANGE_HOSTS[i];
        if(h.length > sfx.length && h.slice(-sfx.length) === sfx){ ok = true; break; }
      }
      return ok && /\.m4s$/i.test(x.pathname);
    }catch(e){ return false; }
  }
  function xwRangeUrl(u, range){
    var m = /^bytes=(\d+)-(\d*)$/i.exec(String(range == null ? '' : range).trim());
    if(!m) return null;
    var s = String(u);
    if(/[?&]__xwr=/.test(s)) return null;
    var hash = s.indexOf('#'), frag = '';
    if(hash >= 0){ frag = s.slice(hash); s = s.slice(0, hash); }
    return s + (s.indexOf('?') >= 0 ? '&' : '?') + '__xwr=' + m[1] + '-' + (m[2] || '') + frag;
  }
  (function(){
    try{
      var XP = XMLHttpRequest.prototype;
      var xOpen = XP.open, xSetHead = XP.setRequestHeader, xSend = XP.send;
      XP.open = function(method, url){
        this.__xwReq = { args: Array.prototype.slice.call(arguments), url: String(url), range: null, headers: [], done: false };
        return xOpen.apply(this, arguments);
      };
      XP.setRequestHeader = function(name, value){
        var st = this.__xwReq;
        if(st && String(name).toLowerCase() === 'range' && xwIsM4s(st.url)){
          st.range = value; /* 先扣住，不发给 WebView */
          return;
        }
        if(st) st.headers.push([name, value]);
        return xSetHead.apply(this, arguments);
      };
      XP.send = function(body){
        var st = this.__xwReq;
        if(st && st.range && !st.done){
          st.done = true;
          var u2 = xwRangeUrl(st.url, st.range);
          if(u2){
            var rt = this.responseType, to = this.timeout, wc = this.withCredentials, a = st.args.slice();
            a[1] = u2;
            try{
              xOpen.apply(this, a);
              for(var i = 0; i < st.headers.length; i++) xSetHead.apply(this, st.headers[i]);
              try{ this.responseType = rt; }catch(e){}
              try{ this.timeout = to; }catch(e){}
              try{ this.withCredentials = wc; }catch(e){}
            }catch(e){}
          }
        }
        return xSend.call(this, body);
      };
    }catch(e){}
    try{
      var ofetch = window.fetch;
      if(ofetch){
        window.fetch = function(input, init){
          try{
            var isStr = (typeof input === 'string');
            var u = isStr ? input : (input && typeof input.url === 'string' ? input.url : '');
            if(u && init && init.headers && xwIsM4s(u)){
              var range = null, nh = null, h = init.headers;
              if(typeof Headers !== 'undefined' && h instanceof Headers){
                range = h.get('Range');
                if(range){ nh = new Headers(h); nh.delete('Range'); }
              }else if(Array.isArray(h)){
                nh = [];
                for(var i = 0; i < h.length; i++){
                  if(String(h[i][0]).toLowerCase() === 'range') range = h[i][1]; else nh.push(h[i]);
                }
              }else if(typeof h === 'object'){
                nh = {};
                for(var k in h){
                  if(String(k).toLowerCase() === 'range') range = h[k]; else nh[k] = h[k];
                }
              }
              if(range){
                var u2 = xwRangeUrl(u, range);
                if(u2){
                  var ni = {}; for(var kk in init) ni[kk] = init[kk];
                  ni.headers = nh;
                  init = ni;
                  input = isStr ? u2 : new Request(u2, input);
                }
              }
            }
          }catch(e){}
          return ofetch.call(this, input, init);
        };
      }
    }catch(e){}
  })();
  function hasBridge(){ return !!(window.Bili && typeof window.Bili.get === 'function'); }
  /* 静态网页 / iOS 网页版没有原生 Bili 桥：看网课整块不可用，只保留本地导图。 */
  var NO_BILI = STANDALONE && !hasBridge();
  function canLogin(){ return hasBridge() || !STANDALONE; }
  function setBiliCookie(name, value){
    if(window.Bili && typeof window.Bili.setCookie === 'function'){
      try{ window.Bili.setCookie(name, value); return Promise.resolve(true); }catch(e){ return Promise.resolve(false); }
    }
    if(!STANDALONE){
      return fetch('/api/bili_cookie?name=' + encodeURIComponent(name) + '&value=' + encodeURIComponent(value), {cache:'no-store'})
        .then(function(r){ return r.ok; }).catch(function(){ return false; });
    }
    return Promise.resolve(false);
  }
  var buvidReady = null;
  function ensureBuvid(){
    if(buvidReady) return buvidReady;
    buvidReady = biliGet('https://api.bilibili.com/x/frontend/finger/spi', 12000).then(function(t){
      var j; try{ j = JSON.parse(t); }catch(e){ return; }
      var d = j.data || {}, ps = [];
      if(d.b_3) ps.push(setBiliCookie('buvid3', d.b_3));
      if(d.b_4) ps.push(setBiliCookie('buvid4', d.b_4));
      return Promise.all(ps);
    }).catch(function(){ buvidReady = null; });
    return buvidReady;
  }

  /* ---------------- 小工具 ---------------- */
  function ee(s){
    return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
      return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
    });
  }
  var PAGE_EL = null;
  function Q(sel){ return PAGE_EL ? PAGE_EL.querySelector(sel) : null; }
  function tip(msg){
    try{ if(typeof toast === 'function'){ toast(msg); return; } }catch(e){}
    try{ alert(String(msg)); }catch(e){}
  }
  function loadJ(k, d){ try{ var s = localStorage.getItem(k); return s ? JSON.parse(s) : d; }catch(e){ return d; } }
  function saveJ(k, v){ try{ localStorage.setItem(k, JSON.stringify(v)); }catch(e){} }
  function cleanText(s){
    return String(s == null ? '' : s).replace(/<[^>]*>/g, '')
      .replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>')
      .replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&#x27;/g,"'")
      .replace(/&nbsp;/g,' ').replace(/&hellip;/g,'…').replace(/&mdash;/g,'—');
  }
  function normPic(u){
    u = String(u || '').trim();
    if(!u) return '';
    if(u.indexOf('//') === 0) return 'https:' + u;
    if(u.indexOf('http://') === 0) return 'https://' + u.slice(7);
    return u;
  }
  function pad2(n){ return n < 10 ? '0' + n : '' + n; }
  function fmtSec(s){
    s = Math.max(0, Math.floor(Number(s) || 0));
    var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60;
    return h > 0 ? (h + ':' + pad2(m) + ':' + pad2(x)) : (pad2(m) + ':' + pad2(x));
  }
  function srtTime(s){
    s = Math.max(0, Number(s) || 0);
    var ms = Math.floor((s % 1) * 1000), t = Math.floor(s);
    var h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), x = t % 60;
    return pad2(h) + ':' + pad2(m) + ':' + pad2(x) + ',' + ('000' + ms).slice(-3);
  }
  function vttTime(s){ return srtTime(s).replace(',', '.'); }
  function parseDur(s){
    if(typeof s === 'number') return s;
    var p = String(s || '').split(':').map(Number);
    if(p.length === 3) return p[0]*3600 + p[1]*60 + p[2];
    if(p.length === 2) return p[0]*60 + p[1];
    return Number(s) || 0;
  }
  function fmtCount(n){
    n = Number(n) || 0;
    if(n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/,'') + '亿';
    if(n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/,'') + '万';
    return String(n);
  }
  function fmtDate(ts){
    ts = Number(ts) || 0; if(!ts) return '';
    var d = new Date(ts * 1000), now = new Date();
    if(d.getFullYear() === now.getFullYear()) return (d.getMonth()+1) + '月' + d.getDate() + '日';
    return d.getFullYear() + '-' + pad2(d.getMonth()+1) + '-' + pad2(d.getDate());
  }

  /* ---------------- MD5（WBI 签名用，自己实现） ---------------- */
  function md5(str){
    var bytes;
    if(typeof TextEncoder !== 'undefined'){
      bytes = new TextEncoder().encode(str);
    }else{
      var enc = unescape(encodeURIComponent(str));
      bytes = new Uint8Array(enc.length);
      for(var i=0;i<enc.length;i++) bytes[i] = enc.charCodeAt(i);
    }
    var len = bytes.length, bitLen = len * 8;
    var total = (((len + 8) >> 6) + 1) * 64;
    var buf = new Uint8Array(total); buf.set(bytes); buf[len] = 0x80;
    var dv = new DataView(buf.buffer);
    dv.setUint32(total - 8, bitLen >>> 0, true);
    dv.setUint32(total - 4, Math.floor(bitLen / 4294967296), true);
    var K = [0xd76aa478,0xe8c7b756,0x242070db,0xc1bdceee,0xf57c0faf,0x4787c62a,0xa8304613,0xfd469501,0x698098d8,0x8b44f7af,0xffff5bb1,0x895cd7be,0x6b901122,0xfd987193,0xa679438e,0x49b40821,0xf61e2562,0xc040b340,0x265e5a51,0xe9b6c7aa,0xd62f105d,0x2441453,0xd8a1e681,0xe7d3fbc8,0x21e1cde6,0xc33707d6,0xf4d50d87,0x455a14ed,0xa9e3e905,0xfcefa3f8,0x676f02d9,0x8d2a4c8a,0xfffa3942,0x8771f681,0x6d9d6122,0xfde5380c,0xa4beea44,0x4bdecfa9,0xf6bb4b60,0xbebfbc70,0x289b7ec6,0xeaa127fa,0xd4ef3085,0x4881d05,0xd9d4d039,0xe6db99e5,0x1fa27cf8,0xc4ac5665,0xf4292244,0x432aff97,0xab9423a7,0xfc93a039,0x655b59c3,0x8f0ccc92,0xffeff47d,0x85845dd1,0x6fa87e4f,0xfe2ce6e0,0xa3014314,0x4e0811a1,0xf7537e82,0xbd3af235,0x2ad7d2bb,0xeb86d391];
    var S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,
             5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
             4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,
             6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
    var a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    function rl(x, c){ return (x << c) | (x >>> (32 - c)); }
    for(var off = 0; off < total; off += 64){
      var M = [];
      for(var j = 0; j < 16; j++) M[j] = dv.getUint32(off + j * 4, true);
      var A = a0, B = b0, C = c0, D = d0;
      for(var k = 0; k < 64; k++){
        var F, g;
        if(k < 16){ F = (B & C) | ((~B) & D); g = k; }
        else if(k < 32){ F = (D & B) | ((~D) & C); g = (5*k + 1) % 16; }
        else if(k < 48){ F = B ^ C ^ D; g = (3*k + 5) % 16; }
        else { F = C ^ (B | ((~D) & 0xFFFFFFFF)); g = (7*k) % 16; }
        var sum = (A + F + K[k] + M[g]) >>> 0;
        var tmp = D; D = C; C = B; B = (B + rl(sum, S[k])) >>> 0; A = tmp;
      }
      a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0;
      c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
    }
    function hx(n){ var s = ''; for(var i=0;i<4;i++) s += ((n >>> (i*8)) & 0xff).toString(16).padStart(2,'0'); return s; }
    return hx(a0) + hx(b0) + hx(c0) + hx(d0);
  }

  /* ---------------- WBI 签名 ---------------- */
  var WBI_TAB = [46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13,37,48,7,16,24,55,40,61,26,17,0,1,60,51,30,4,22,25,54,21,56,59,6,63,57,62,11,36,20,34,44,52];
  var WBI = { key:'', at:0 };
  function cacheWbiFromNav(d){
    try{
      var w = (d && d.wbi_img) || {};
      var img = String(w.img_url || '').split('/').pop().split('.')[0];
      var sub = String(w.sub_url || '').split('/').pop().split('.')[0];
      var ae = img + sub, m = '';
      for(var i = 0; i < WBI_TAB.length; i++){ var ix = WBI_TAB[i]; if(ix < ae.length) m += ae.charAt(ix); }
      m = m.slice(0, 32);
      if(m){ WBI.key = m; WBI.at = Date.now(); }
    }catch(e){}
  }
  function getWbiKey(force){
    if(!force && WBI.key && Date.now() - WBI.at < 6 * 3600 * 1000) return Promise.resolve(WBI.key);
    return biliGet('https://api.bilibili.com/x/web-interface/nav', 15000).then(function(t){
      var j = JSON.parse(t);
      cacheWbiFromNav(j.data || {});
      if(!WBI.key) throw new Error('没拿到 B 站签名');
      return WBI.key;
    });
  }
  function encWbiV(v){ return encodeURIComponent(String(v).replace(/[!'()*]/g, '')).replace(/%20/g, '+'); }
  function queryString(params){
    var p = {}, k;
    for(k in params) if(Object.prototype.hasOwnProperty.call(params,k) && params[k] !== undefined && params[k] !== null) p[k] = params[k];
    return Object.keys(p).sort().map(function(key){ return encWbiV(key) + '=' + encWbiV(p[key]); }).join('&');
  }
  function wbiUrl(path, params){
    return getWbiKey(false).then(function(mix){
      var p = {}, k;
      for(k in params) if(Object.prototype.hasOwnProperty.call(params,k) && params[k] !== undefined && params[k] !== null) p[k] = params[k];
      p.wts = Math.floor(Date.now() / 1000);
      var keys = Object.keys(p).sort();
      var q = keys.map(function(key){ return encWbiV(key) + '=' + encWbiV(p[key]); }).join('&');
      var w = md5(q + mix);
      return 'https://api.bilibili.com' + path + '?' + q + '&w_rid=' + w;
    });
  }
  function apiErr(j){
    var c = j && j.code;
    if(c === -412) return 'B站暂时限制了搜索请求，过一会儿再试';
    if(c === -400) return '搜索参数被拒绝，换个关键词或分区试试';
    if(c === -101) return '需要登录 B 站';
    return (j && (j.message || j.msg)) || ('B站返回错误 ' + c);
  }
  function parseSearchJson(t){
    var j; try{ j = JSON.parse(t); }catch(e){ throw new Error('B站返回格式不对'); }
    if(j.code !== 0) throw new Error(apiErr(j));
    return j;
  }
  function usableSearch(j){
    var d = (j && j.data) || {};
    if(d.v_voucher) return false;
    if(!('result' in d) && d.numResults == null) return false;
    return true;
  }
  /* 搜索风控：wbi 版偶尔只返回 v_voucher；换旧版 search/type 再试一次 */
  function biliSearch(params){
    var oldUrl = 'https://api.bilibili.com/x/web-interface/search/type?' + queryString(params);
    function viaOld(){
      return biliGet(oldUrl, 25000).then(parseSearchJson).then(function(j2){
        if(usableSearch(j2)) return j2;
        throw new Error('B站搜索暂时受限，过一会儿再试');
      });
    }
    return ensureBuvid().then(function(){
      return wbiUrl('/x/web-interface/wbi/search/type', params);
    }).then(function(u){ return biliGet(u, 25000); })
      .then(parseSearchJson)
      .then(function(j){ if(usableSearch(j)) return j; return viaOld(); },
            function(){ return viaOld(); });
  }

  /* ---------------- 状态 ---------------- */
  var ORDERS = [{v:'totalrank',l:'综合'},{v:'click',l:'最多播放'},{v:'pubdate',l:'最新'},{v:'stow',l:'最多收藏'},{v:'dm',l:'最多弹幕'}];
  var DURS = [{v:'0',l:'不限'},{v:'1',l:'10分钟内'},{v:'2',l:'10–30分'},{v:'3',l:'30–60分'},{v:'4',l:'60分以上'}];
  var TIMES = [{v:'0',l:'不限'},{v:'7',l:'一周内'},{v:'30',l:'一个月内'},{v:'180',l:'半年内'},{v:'365',l:'一年内'}];
  var RANGES = [{v:'208',l:'校园学习'},{v:'36',l:'知识'},{v:'188',l:'科技'},{v:'209',l:'职业职场'}];
  var KEYS = { pick:'xww_bili_picked', notes:'xww_bili_notes', filt:'xww_bili_filters', last:'xww_bili_last', ui:'xww_bili_ui', netday:'xww_bili_netday', fans:'xww_bili_fans', cc:'xww_bili_cc', follow:'xww_bili_follow' };
  var ST = {
    tab:'search', view:'main', booted:false,
    q:'', loading:false, results:[], seen:{}, page:1, hasMore:true, filtered:0, searchSeq:0, searchDirty:false,
    searchMode:'video', resultsKind:'video', author:null, authorFrom:null,
    authorView:{ keyword:'', draft:'', filter:{type:'all', id:'', name:''}, page:0, total:0, size:0, loaded:0, base:[], token:0, autoTimer:null,
      collections:[], colPage:0, colTotal:0, colSize:0, colHasMore:false, colsLoaded:false, colsBusy:false, colsError:'', colSeq:0, colsModalOpen:false },
    topic:{recs:[], videos:[], picked:{}, expanded:{}, focus:false, pages:0, fetched:0},
    filters:{order:'totalrank', dur:'0', time:'0', range:'208'}, filterPanel:'', filterBoxOpen:false,
    picked:[], notes:{}, followed:[], cat:'__all', catPickIdx:-1, catPickOpts:[],
    user:null, userChecked:false,
    video:null, parts:[], partIdx:0, partsOpen:true, pv:null, chapters:[], qualityList:[], quality:0,
    queue:[], qi:0, playSeq:0, partSeq:0, pvSeq:0, detail:null,
    noteAt:0, sub:null, subLang:0, subSeq:0, subQuery:'', tracks:null, errorMsg:'', segs:[],
    aiSeq:0, aiBusy:false, aiResults:[], aiQuery:'',
    batchSeq:0, batchLog:[], batchNow:'',
    modalOpen:false, qrToken:0, qrTimer:null, afterLogin:null, transcript:null,
    ccPref:(loadJ(KEYS.cc, true) !== false), ccOn:false, ccSilent:false,
    cc:{ seq:0, cid:'', available:false, loading:false, label:'', needLogin:false, urls:[] },
    flashTimer:null, flashEndAt:0,
    lpTimer:null, lpActive:false, lpPrev:1, lpX:0, lpY:0,
    dashPlayer:null, dashUrl:'', dashFailFor:'',
    fs:false, fsNoteAt:0, fsNoteWasPlaying:false, sw:null, swHintTimer:null,
    mapKey:null, mapSel:null, mapSelfTest:false, mapRevealed:{}, mapMode:'mind',
    mapEditId:null, mapEditNew:false, mapEditOrig:'', mapEditPrevSel:null,
    mapZoom:1, mapPanX:0, mapPanY:0, mapSwallowClick:false, mapImgFor:null, mapLastTapId:null, mapLastTapAt:0, mapUndo:null, mapUndoTimer:null, libUndo:null, libUndoTimer:null,

  };
  ST.picked = loadJ(KEYS.pick, []);
  if(!Array.isArray(ST.picked)) ST.picked = [];
  ST.picked = ST.picked.filter(function(v){ return v && v.bvid; });
  ST.picked.forEach(function(v){ if(typeof v.cat !== 'string') v.cat = ''; if(typeof v.q !== 'string') v.q = ''; });
  ST.notes = loadJ(KEYS.notes, {});
  if(!ST.notes || typeof ST.notes !== 'object' || Array.isArray(ST.notes)) ST.notes = {};
  var __notesMigrated = false;
  Object.keys(ST.notes).forEach(function(k){
    var g = ST.notes[k];
    if(!g || typeof g !== 'object'){ delete ST.notes[k]; return; }
    if(!Array.isArray(g.items)) g.items = [];
    if(typeof g.flow !== 'string') g.flow = '';
    if(normalizeMap(g, false)) __notesMigrated = true;
  });
  if(__notesMigrated) saveNotes();
  ST.followed = loadJ(KEYS.follow, []);
  if(!Array.isArray(ST.followed)) ST.followed = [];
  ST.followed = ST.followed.filter(function(u){ return u && u.mid && u.uname; });
  ST.followed.forEach(function(u){ u.mid = String(u.mid); u.uname = cleanText(u.uname || ''); u.face = normPic(u.face || ''); u.fans = Number(u.fans) || 0; });
  (function(){
    var f = loadJ(KEYS.filt, null);
    if(f && typeof f === 'object'){
      if(ORDERS.some(function(o){return o.v===f.order;})) ST.filters.order = f.order;
      if(DURS.some(function(o){return o.v===f.dur;})) ST.filters.dur = f.dur;
      if(TIMES.some(function(o){return o.v===f.time;})) ST.filters.time = f.time;
      if(RANGES.some(function(o){return o.v===f.range;})) ST.filters.range = f.range;
    }
  })();
  (function(){
    var ui = loadJ(KEYS.ui, null);
    if(ui && typeof ui === 'object'){
      if(ui.tab === 'search' || ui.tab === 'picked' || ui.tab === 'notes') ST.tab = ui.tab;
      if(typeof ui.cat === 'string') ST.cat = ui.cat;
      if(ui.mode === 'user' || ui.mode === 'video' || ui.mode === 'topic') ST.searchMode = ui.mode;
    }
    ST.resultsKind = ST.searchMode === 'user' ? 'user' : (ST.searchMode === 'topic' ? 'topic' : 'video');
  })();

  function savePicked(){ saveJ(KEYS.pick, ST.picked); }
  function saveFollowed(){ saveJ(KEYS.follow, ST.followed); }
  function followedById(mid){
    mid = String(mid || '');
    for(var i = 0; i < ST.followed.length; i++) if(String(ST.followed[i].mid) === mid) return ST.followed[i];
    return null;
  }
  function isFollowed(mid){ return !!followedById(mid); }
  function followTargetByMid(mid){
    mid = String(mid || '');
    if(!mid) return null;
    if(ST.author && String(ST.author.mid || '') === mid) return ST.author;
    function pick(x){
      if(!x) return null;
      var xm = String(x.mid == null ? '' : x.mid);
      if(xm !== mid) return null;
      return { mid:mid, uname:x.uname || x.author || '', face:x.pic || x.face || '', fans:Number(x.fans) || 0, sign:x.sign || '' };
    }
    if(ST.results){
      for(var i = 0; i < ST.results.length; i++){
        var r = pick(ST.results[i]); if(r) return r;
      }
    }
    if(ST.topic && ST.topic.recs){
      for(var j = 0; j < ST.topic.recs.length; j++){
        var tr = pick(ST.topic.recs[j]); if(tr) return tr;
      }
    }
    var f = followedById(mid);
    if(f) return f;
    return { mid:mid, uname:'', face:'', fans:0, sign:'' };
  }
  function toggleFollow(u){
    if(!u || !u.mid){ tip('这位 UP主 缺少账号信息，暂时不能关注'); return false; }
    var mid = String(u.mid), i = -1;
    for(var n = 0; n < ST.followed.length; n++) if(String(ST.followed[n].mid) === mid){ i = n; break; }
    if(i >= 0){
      ST.followed.splice(i, 1);
      tip('已取消关注');
    }else{
      var name = cleanText(u.uname || '') || 'UP主';
      ST.followed.unshift({ mid:mid, uname:name, face:normPic(u.face || u.pic || ''),
        fans:Number(u.fans) || 0, sign:cleanText(u.sign || ''), at:Date.now() });
      tip('已关注，可在「待看」里直接进入');
    }
    saveFollowed();
    refreshFollowButtons();
    return true;
  }
  function refreshFollowButtons(){
    var root = PAGE_EL || document;
    var els = root.querySelectorAll('[data-follow]');
    for(var i = 0; i < els.length; i++){
      var on = isFollowed(els[i].dataset.follow);
      els[i].classList.toggle('on', on);
      els[i].textContent = on ? '已关注' : '＋ 关注';
      els[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }
  function saveNotes(){ saveJ(KEYS.notes, ST.notes); }
  function saveFilters(){ saveJ(KEYS.filt, ST.filters); }
  function saveUI(){ saveJ(KEYS.ui, { tab:ST.tab, cat:ST.cat, mode:ST.searchMode }); }
  function isPicked(bvid){ return ST.picked.some(function(v){ return v.bvid === bvid; }); }
  function pickedIndex(bvid){ for(var i=0;i<ST.picked.length;i++) if(ST.picked[i].bvid===bvid) return i; return -1; }
  function noteCount(){ var n=0; for(var k in ST.notes){ if(noteHas(ST.notes[k])) n++; } return n; }
  function allCats(){
    var seen = {}, arr = [];
    ST.picked.forEach(function(v){ var c = String(v.cat || ''); if(c && !seen[c]){ seen[c] = 1; arr.push(c); } });
    return arr;
  }
  function catCount(cat){ var n = 0; ST.picked.forEach(function(v){ if(String(v.cat || '') === cat) n++; }); return n; }
  function uncatCount(){ var n = 0; ST.picked.forEach(function(v){ if(!v.cat) n++; }); return n; }
  function ensureCatValid(){
    if(ST.cat === '__all') return;
    if(ST.cat === '__none'){
      if(!uncatCount()){
        ST.cat = '__all'; saveUI();
      }
      return;
    }
    if(allCats().indexOf(ST.cat) < 0){ ST.cat = '__all'; saveUI(); }
  }
  function pickedViewIndices(){
    var arr = [];
    ST.picked.forEach(function(v, i){
      var c = String(v.cat || '');
      if(ST.cat === '__all' || (ST.cat === '__none' ? !c : c === ST.cat)) arr.push(i);
    });
    return arr;
  }
  function visiblePicked(){
    return pickedViewIndices().map(function(i){ return ST.picked[i]; });
  }
  function barPicked(){ return ST.tab === 'picked' ? visiblePicked() : ST.picked.slice(); }
  function normalizeCat(s){
    s = String(s == null ? '' : s).replace(/[\r\n]+/g, ' ').trim();
    if(!s) return '';
    if(s.length > 20) s = s.slice(0, 20);
    if(s === '__all' || s === '__none' || s === '全部' || s === '未分类' || s.indexOf('__') === 0) return null;
    return s;
  }
  function pickCatFor(v){
    var q = String((v && v.q) || '').replace(/^["“]|["”]$/g, '').trim();
    if(q){ var c = normalizeCat(q); if(c) return c; }
    if(ST.tab === 'picked' && ST.cat !== '__all' && ST.cat !== '__none'){
      var c2 = normalizeCat(ST.cat);
      if(c2) return c2;
    }
    return '';
  }
  function setPickedCat(idx, cat){
    var v = ST.picked[idx]; if(!v) return;
    var c = normalizeCat(cat);
    if(c === null){ tip('换个分类名'); return; }
    v.cat = c; savePicked(); saveUI(); closeModal();
    if(ST.tab === 'picked' && ST.view === 'main') renderPicked();
    updateChrome();
    tip(c ? ('已移到「' + c + '」') : '已移到未分类');
  }
  function openCatPicker(idx){
    var v = ST.picked[idx]; if(!v) return;
    ST.catPickIdx = idx;
    var cats = allCats();
    ST.catPickOpts = [''].concat(cats);
    var cur = String(v.cat || '');
    var opts = ST.catPickOpts.map(function(c, i){
      return '<button class="bili-catopt' + (c === cur ? ' on' : '') + '" type="button" data-catpick="' + i + '">' + ee(c || '未分类') + '</button>';
    }).join('');
    var ttl = String(v.title || v.bvid); if(ttl.length > 60) ttl = ttl.slice(0, 60) + '…';
    openModal('<div class="bili-mhd"><div class="bili-mt">分类</div><button class="bili-mx" data-mx="1" type="button">✕</button></div>' +
      '<div class="bili-mhsub">' + ee(ttl) + '</div>' +
      '<div class="bili-catopts">' + opts + '</div>' +
      '<div class="bili-catnew"><input id="biliCatNew" type="text" maxlength="20" placeholder="新分类名" autocomplete="off">' +
      '<button class="bili-mbtn primary" type="button" data-catnew="1">新建并移入</button></div>');
  }

  /* ---------------- 注入样式与页面 ---------------- */
  var CSS = `
#biliPage [hidden]{display:none!important}
#biliPage{position:fixed;left:0;right:0;top:0;max-width:680px;margin:0 auto;height:var(--appvh,100dvh);
  background:var(--bg);color:var(--fg);z-index:95;display:none;flex-direction:column;overflow:hidden;font:inherit}
#biliPage.on{display:flex}
#biliPage *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
.bili-hd{flex:0 0 auto;display:flex;align-items:center;gap:10px;padding:12px 16px 10px;
  padding-top:calc(12px + env(safe-area-inset-top));background:var(--panel);border-bottom:1px solid var(--line)}
.bili-back{width:34px;height:34px;border:0;background:transparent;color:var(--mid);font-size:25px;line-height:1;padding:0;margin-left:-6px;flex:0 0 auto}
.bili-hdmid{flex:1;min-width:0}
.bili-title{font-size:15px;font-weight:600;letter-spacing:.05em;color:var(--fg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bili-sub{font-size:11px;color:var(--dim);letter-spacing:.02em;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bili-hdbtn{flex:0 0 auto;border:0;background:transparent;color:var(--dim);font:inherit;font-size:12px;padding:8px 2px 8px 8px}
.bili-hdbtn.logged{color:var(--accent)}
.bili-searchwrap{flex:0 0 auto;display:flex;gap:8px;align-items:center;padding:10px 14px 8px;background:var(--bg)}
.bili-searchbox{position:relative;flex:1;min-width:0}
#biliQ{width:100%;background:var(--panel2);border:1px solid var(--line);border-radius:12px;
  padding:10px 34px 10px 13px;color:var(--fg);font:inherit;font-size:14px;outline:none}
#biliQ:focus{border-color:rgba(134,169,206,.55)}
#biliQ::placeholder{color:#5b626d}
.bili-qclear{position:absolute;right:4px;top:50%;transform:translateY(-50%);border:0;background:transparent;color:var(--dim);font-size:19px;padding:4px 9px}
.bili-gobtn{flex:0 0 auto;border:0;border-radius:12px;background:var(--accent);color:#08131f;
  padding:10px 15px;font:inherit;font-size:13px;font-weight:600;letter-spacing:.04em}
.bili-gobtn:active{opacity:.8}
.bili-smodes{flex:0 0 auto;display:flex;align-items:center;gap:6px;padding:0 14px 8px;background:var(--bg)}
.bili-smode{border:1px solid var(--line);background:transparent;color:var(--dim);border-radius:999px;padding:5px 10px;font:inherit;font-size:11.5px;line-height:1.2}
.bili-smode.on{border-color:rgba(134,169,206,.45);background:rgba(134,169,206,.12);color:#dbe7f4}
.bili-tabs{flex:0 0 auto;display:flex;align-items:stretch;gap:26px;padding:2px 16px 0;background:var(--bg);border-bottom:1px solid var(--line)}
.bili-tab{position:relative;border:0;background:none;padding:9px 2px 10px;color:#77808b;font:inherit;font-size:13px;letter-spacing:.06em}
.bili-tab.on{color:var(--fg);font-weight:600}
.bili-tab.on:after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:2px;border-radius:2px;background:var(--accent)}
.bili-tabn{margin-left:4px;font-size:10.5px;color:var(--dim);font-weight:400}
.bili-tab.on .bili-tabn{color:var(--accent)}
.bili-filterbtn{margin-left:auto;border:0;background:transparent;color:#7b8490;font:inherit;font-size:12px;letter-spacing:.04em;padding:0 0 8px 8px}
.bili-filterbtn.on{color:var(--accent)}
.bili-filterbtn .n{display:inline-block;margin-left:4px;padding:0 4px;border:1px solid rgba(134,169,206,.35);border-radius:999px;font-size:9.5px;line-height:1.45;color:var(--accent)}
.bili-fhint{font-size:10.5px;color:var(--dim);line-height:1.7;margin:-2px 0 9px}
.bili-body{flex:1;min-height:0;display:flex;flex-direction:column}
.bili-pane{flex:1;min-height:0;overflow-y:auto;padding:10px 14px 24px;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;touch-action:pan-y}
.bili-filters{display:flex;flex-wrap:wrap;gap:6px;padding:0 0 9px}
.bili-filters::-webkit-scrollbar{display:none}
.bili-fbtn{flex:0 0 auto;background:rgba(255,255,255,.035);border:1px solid rgba(255,255,255,.07);border-radius:999px;
  color:#aab2bd;padding:6px 10px;font:inherit;font-size:11.5px;white-space:nowrap;line-height:1.3;letter-spacing:.02em}
.bili-fbtn.on{border-color:rgba(134,169,206,.5);color:#dbe7f4;background:rgba(134,169,206,.1)}
.bili-fbtn .ar{font-size:9px;color:#6f7782;margin-left:3px}
.bili-panel{background:var(--panel2);border:1px solid var(--line);border-radius:12px;padding:9px 10px 10px;margin:0 0 10px}
.bili-plabel{font-size:10.5px;color:var(--gold);letter-spacing:.14em;margin:0 0 7px}
.bili-opts{display:flex;gap:6px;flex-wrap:wrap}
.bili-opt{background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.07);border-radius:8px;padding:5px 10px;
  font:inherit;font-size:12px;color:#a9b1bc}
.bili-opt.on{color:#0c141d;background:var(--accent);border-color:var(--accent);font-weight:600}
.bili-results{display:flex;flex-direction:column}
.bili-row{display:flex;gap:11px;align-items:flex-start;padding:11px 2px;border-bottom:1px solid rgba(255,255,255,.055);cursor:pointer}
.bili-row:active{background:rgba(255,255,255,.025)}
.bili-row.sel{background:rgba(134,169,206,.075);box-shadow:inset 2px 0 0 rgba(134,169,206,.75);border-radius:10px;border-bottom-color:transparent;padding-left:10px;padding-right:6px}
.bili-thumb{position:relative;flex:0 0 auto;width:128px;aspect-ratio:16/9;border-radius:10px;overflow:hidden;background:#1a2029}
.bili-thumb img{position:relative;width:100%;height:100%;object-fit:cover;display:block}
.bili-thumb .ph{position:absolute;inset:0;display:grid;place-items:center;color:#5b6572;font-size:11px}
.bili-thumb .dur{position:absolute;right:5px;top:5px;background:rgba(0,0,0,.62);color:#e6edf6;font-size:10px;padding:1px 5px;border-radius:4px;letter-spacing:.02em}
.bili-thumb .play{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:32px;height:32px;border-radius:50%;
  background:rgba(0,0,0,.5);color:#fff;font-size:12px;display:grid;place-items:center;pointer-events:none}
.bili-info{flex:1;min-width:0}
.bili-ititle{font-size:13.5px;line-height:1.5;color:var(--fg);font-weight:500;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;letter-spacing:.01em}
.bili-imeta{display:flex;gap:7px;flex-wrap:wrap;align-items:center;font-size:11px;color:var(--dim);margin-top:6px;line-height:1.5}
.bili-imeta .badge{color:#b7a07a;border:1px solid rgba(201,175,131,.28);border-radius:4px;padding:0 5px;font-size:10px}
.bili-check{flex:0 0 auto;width:21px;height:21px;border-radius:50%;border:1.5px solid rgba(255,255,255,.18);display:grid;place-items:center;margin-top:2px;font-size:12px;color:transparent;line-height:1}
.bili-row.sel .bili-check{border-color:rgba(134,169,206,.9);background:var(--accent);color:#08131f}
.bili-more{display:block;width:100%;margin:14px 0 4px;background:transparent;border:1px solid var(--line2);border-radius:11px;padding:11px;color:#a9b2bd;font:inherit;font-size:12.5px}
.bili-more:disabled{opacity:.5}
.bili-meta{font-size:10.5px;color:#5f6874;line-height:1.8;margin:0 0 8px}
.bili-footnote{font-size:10.5px;color:#5e6670;text-align:center;line-height:1.75;margin-top:12px}
.bili-empty{padding:20px 2px 8px}
.bili-empty .et{font-size:16px;color:var(--fg);font-weight:600;letter-spacing:.03em;margin:0 0 8px}
.bili-empty .ep{font-size:12.5px;color:var(--mid);line-height:1.9;margin:0 0 16px}
.bili-qchips{display:flex;flex-wrap:wrap;gap:7px;margin:0 0 20px}
.bili-qchip{background:transparent;border:1px solid rgba(255,255,255,.1);border-radius:999px;padding:7px 12px;color:#b9c1cc;font:inherit;font-size:12px}
.bili-qchip:active{background:rgba(134,169,206,.12)}
.bili-mcard{background:linear-gradient(180deg,rgba(255,255,255,.045),rgba(255,255,255,.015));border:1px solid rgba(255,255,255,.065);border-radius:14px;padding:13px 14px}
.bili-mcard .mt{font-size:12.5px;color:var(--gold);font-weight:600;margin:0 0 7px;letter-spacing:.04em}
.bili-mcard .mp{font-size:12.8px;color:#aab2bd;line-height:1.9;margin:0}
.bili-mcard .ml{background:none;border:0;color:#aebfd3;font:inherit;font-size:12px;padding:8px 0 0;letter-spacing:.02em}
.bili-loading{display:flex;align-items:center;justify-content:center;gap:9px;padding:34px 0;color:var(--dim);font-size:12.5px}
.bili-loading i{width:14px;height:14px;border-radius:50%;border:2px solid rgba(255,255,255,.14);border-top-color:var(--accent);animation:biliSpin .8s linear infinite}
@keyframes biliSpin{to{transform:rotate(360deg)}}
.bili-error{padding:26px 4px;text-align:center;font-size:12.5px;color:var(--mid);line-height:1.9}
.bili-error button{margin-top:10px;background:rgba(134,169,206,.14);border:1px solid rgba(134,169,206,.35);border-radius:9px;padding:8px 14px;color:#dbe7f4;font:inherit;font-size:12px}
.bili-bar{flex:0 0 auto;display:flex;align-items:center;gap:10px;background:var(--panel);border-top:1px solid var(--line);
  padding:9px 14px calc(9px + env(safe-area-inset-bottom))}
.bili-bar .btxt{flex:1;font-size:12px;color:var(--mid);min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bili-bar .btxt b{color:var(--fg)}
.bili-textbtn{background:none;border:0;color:var(--dim);font:inherit;font-size:12px;padding:6px 4px}
.bili-start{flex:0 0 auto;border:0;border-radius:11px;background:#e9e6df;color:#12151b;padding:10px 16px;font:inherit;font-size:13px;font-weight:700;letter-spacing:.03em}
.bili-pickrow{cursor:pointer;align-items:center}
.bili-pickmeta{font-size:11px;color:var(--dim);margin-top:5px;line-height:1.5;display:flex;gap:7px;flex-wrap:wrap;align-items:center}
.bili-pickacts{flex:0 0 auto;display:flex;align-items:center;gap:2px;margin-left:2px}
.bili-pickacts button{width:26px;height:26px;border:0;background:transparent;color:#69727e;font-size:14px;padding:0;line-height:1}
.bili-pickacts button:active{color:var(--fg)}
.bili-paneTitle{font-size:11px;color:var(--gold);letter-spacing:.16em;margin:2px 0 10px}
.bili-paneHead{display:flex;align-items:center;gap:10px;margin:2px 0 10px}
.bili-paneHead .bili-paneTitle{margin:0;flex:1}
.bili-miniLink{border:0;background:none;color:var(--accent);font:inherit;font-size:12px;padding:4px 0}
.bili-cats{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 10px}
.bili-cat{border:1px solid rgba(255,255,255,.08);background:transparent;border-radius:999px;padding:5px 10px;color:#a9b2bd;font:inherit;font-size:11.5px;line-height:1.4;letter-spacing:.01em}
.bili-cat.on{border-color:rgba(134,169,206,.5);background:rgba(134,169,206,.1);color:#dbe7f4}
.bili-catn{font-size:9.5px;color:#7d8896;margin-left:4px}
.bili-cat.on .bili-catn{color:var(--accent)}
.bili-catbadge{border:0;background:rgba(201,175,131,.1);color:#d8c39a;border-radius:5px;padding:1px 6px;font:inherit;font-size:10.5px;line-height:1.5;white-space:nowrap}
.bili-catopts{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 14px}
.bili-catopt{border:1px solid rgba(255,255,255,.08);background:rgba(255,255,255,.04);border-radius:999px;padding:6px 12px;color:#b3bcc8;font:inherit;font-size:12px}
.bili-catopt.on{border-color:rgba(134,169,206,.5);background:rgba(134,169,206,.1);color:#dbe7f4}
.bili-catnew{display:flex;gap:6px}
.bili-catnew input{flex:1;min-width:0;background:var(--panel2);border:1px solid var(--line2);border-radius:9px;padding:8px 10px;color:var(--fg);font:inherit;font-size:13px;outline:none}
.bili-catnew input:focus{border-color:rgba(134,169,206,.5)}
.bili-noteTop{font-size:12px;color:var(--dim);line-height:1.85;margin:0 0 12px}
.bili-noteBtns{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 8px}
.bili-miniBtn{border:1px solid rgba(255,255,255,.09);background:rgba(255,255,255,.04);border-radius:9px;padding:7px 11px;color:#acb6c2;font:inherit;font-size:12px}
.bili-ngroup{padding:0 0 12px;margin:0 0 12px;border-bottom:1px solid rgba(255,255,255,.055)}
.bili-ngtitle{font-size:12.5px;color:var(--fg);font-weight:600;line-height:1.55;margin:0 0 2px}
.bili-ngsub{font-size:10.5px;color:var(--dim);margin:0 0 4px}
.bili-nrow{display:flex;gap:9px;align-items:flex-start;padding:7px 0}
.bili-ntime{flex:0 0 auto;border:0;background:rgba(134,169,206,.1);color:var(--accent);font:inherit;font-size:11px;
  font-family:ui-monospace,Menlo,monospace;padding:2px 6px;border-radius:5px;letter-spacing:.02em}
.bili-ntext{flex:1;min-width:0;font-size:12.5px;color:#c7ced9;line-height:1.7;word-break:break-word}
.bili-ndel{flex:0 0 auto;border:0;background:transparent;color:#56606b;font-size:14px;padding:0 2px}
.bili-nghead{display:flex;align-items:flex-start;gap:8px;justify-content:space-between}
.bili-nghead .bili-ngtitle{flex:1;min-width:0}
.bili-recallbtn{flex:0 0 auto;border:0;background:transparent;color:var(--accent);font:inherit;font-size:10.5px;padding:2px 0;white-space:nowrap}
.bili-kwlist{margin:2px 0 0}
.bili-flowwrap{margin:7px 0 0}
.bili-flow{display:block;width:100%;min-height:88px;box-sizing:border-box;resize:vertical;background:rgba(255,255,255,.03);border:1px dashed rgba(255,255,255,.15);border-radius:9px;padding:8px 10px;color:#d3dae4;font:inherit;font-size:12.5px;line-height:1.75;outline:none}
.bili-flow:focus{border-color:rgba(134,169,206,.45);background:rgba(255,255,255,.045)}
.bili-flowhint{font-size:10.5px;color:#626c78;line-height:1.65;margin-top:5px}
.bili-ngroup.recall .bili-flowwrap,
.bili-ngroup.recall .bili-ntime{display:none}
.bili-vnotehead{display:flex;align-items:center;gap:8px;margin:2px 0 2px}
.bili-vnotehead .bili-rowlabel{margin:0}
.bili-vnotehint{font-size:10.5px;color:#626c78;line-height:1.5}
.bili-kwchips{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 6px}
.bili-kwchip{border:1px solid rgba(255,255,255,.1);border-radius:999px;padding:4px 9px;font-size:11.5px;color:#cfd8e4;background:rgba(255,255,255,.035)}
.bili-recallkw{margin:0 0 12px}
.bili-recallhint{font-size:10.5px;color:var(--dim);line-height:1.6}
/* 导图（卡片 + 全屏画布） */
.bili-mapcard{border:1px solid rgba(255,255,255,.07);background:rgba(255,255,255,.02);border-radius:12px;padding:10px 12px;margin:0 0 10px}
.bili-mapcard .mct{font-size:13px;color:var(--fg);font-weight:500;line-height:1.5;word-break:break-word}
.bili-mapcard .mchead{display:flex;align-items:flex-start;gap:8px}
.bili-mapcard .mchead .mct{flex:1;min-width:0}
.bili-mapcard .bili-mapexportcard{flex:0 0 auto;border:1px solid rgba(255,255,255,.08);background:transparent;color:#93a4b7;font:inherit;font-size:11px;line-height:1.4;padding:4px 9px;border-radius:999px}
.bili-mapcard .mcs{font-size:10.5px;color:var(--dim);margin:3px 0 6px;line-height:1.6}
.bili-mapcard .mcp{display:flex;flex-wrap:wrap;gap:5px;margin:0 0 8px}
.bili-mapcard .mcp span{font-size:11px;color:#b8c2ce;border:1px solid rgba(255,255,255,.08);border-radius:999px;padding:2px 8px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bili-mapcard .bili-mapact{display:flex;align-items:center;gap:8px}
.bili-mapcard .bili-mapdel{border:0;background:transparent;color:#b48f8f;font:inherit;font-size:11px;padding:6px 4px}
.bili-mapcard .bili-mapcourse{border:0;background:transparent;color:#9fc1e2;font:inherit;font-size:12px;padding:6px 4px}
.bili-libundo{display:flex;align-items:center;gap:10px;margin:0 0 10px;padding:7px 10px;border-radius:10px;background:rgba(201,175,131,.10);border:1px solid rgba(201,175,131,.16);font-size:11.5px;color:#d6c4a5;line-height:1.4}
.bili-libundo span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bili-libundo button{border:0;background:transparent;color:#e7d5b4;font:inherit;font-size:12px;padding:0 2px;flex:0 0 auto}
.bili-mapbtn{border:1px solid rgba(134,169,206,.4);background:rgba(134,169,206,.12);color:#dce9f7;font:inherit;font-size:12px;border-radius:9px;padding:7px 12px}
.bili-mapview{position:fixed;inset:0;z-index:140;background:#0b1017;display:flex;flex-direction:column}
.bili-mapbar{position:relative;z-index:2;flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid rgba(255,255,255,.06);background:rgba(11,16,24,.97);padding-top:calc(10px + env(safe-area-inset-top))}
.bili-mapbar .mback{width:34px;height:34px;border:0;background:transparent;color:#c8d2de;font-size:25px;line-height:1;flex:0 0 auto;padding:0}
.bili-mapbar .mttl{flex:1;min-width:0;font-size:13px;color:#e6ebf1;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bili-mapbar .mbtn{border:0;background:transparent;color:#9fadbf;font:inherit;font-size:12px;padding:7px 6px;border-radius:9px;flex:0 0 auto;letter-spacing:.02em}
.bili-mapbar .mbtn.on{background:rgba(201,175,131,.10);color:#e4d3b1}
.bili-mapcanvas{position:relative;flex:1;min-height:0;overflow:auto;padding:26px 26px 120px 20px;background:radial-gradient(circle at 16px 16px, rgba(255,255,255,.035) 1px, transparent 1px) 0 0/32px 32px,#0d1014;touch-action:manipulation}
.bili-mapcanvas.zoomcanvas{position:relative;overflow:hidden;padding:0;touch-action:none;overscroll-behavior:contain;background:radial-gradient(1100px 650px at 12% 8%, rgba(122,179,224,.07), transparent 60%),radial-gradient(900px 650px at 88% 92%, rgba(201,175,131,.05), transparent 62%),radial-gradient(circle at 16px 16px, rgba(255,255,255,.03) 1px, transparent 1.2px) 0 0/30px 30px,#0b1017}
.mapstage{position:absolute;left:0;top:0;padding:22px 26px 64px 26px;transform-origin:0 0;will-change:transform}
.bili-mapzoom{position:absolute;right:12px;top:12px;z-index:5;border:1px solid rgba(255,255,255,.10);background:rgba(18,25,36,.84);color:#c8d4e3;font:inherit;font-size:11px;line-height:1;padding:8px 11px;border-radius:999px;box-shadow:0 6px 20px rgba(0,0,0,.3)}
.bili-mapimgsheet{position:absolute;left:0;right:0;top:0;bottom:0;z-index:30;background:rgba(0,0,0,.56);display:flex;align-items:flex-end;justify-content:center}
.bili-mapimgcard{width:100%;max-width:440px;background:#151b25;border:1px solid rgba(255,255,255,.1);border-radius:16px 16px 0 0;padding:14px 14px calc(14px + env(safe-area-inset-bottom));display:flex;flex-direction:column;gap:8px}
.bili-mapimgtitle{font-size:12px;color:#aab6c4;line-height:1.5;text-align:center;margin:0 0 4px;word-break:break-word;padding:0 8px}
.bili-mapimgcard button{border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.04);color:#e0e8f2;font:inherit;font-size:14px;padding:13px;border-radius:12px}
.bili-mapimgcard button.cancel{color:#8793a2;background:transparent;border-color:transparent}
.bili-mapimgcard button.remove{color:#cf8f8f;background:transparent}
.bili-mapview.selftest .mmnode:not(.reveal) .mmimg,
.bili-mapview.selftest .olrow:not(.reveal) .olimg{display:none}
.mmtree{display:flex;align-items:center;min-width:min-content;width:max-content;position:relative;z-index:1}
.mmlinks{position:absolute;left:0;top:0;z-index:0;pointer-events:none;overflow:visible}
.mmnodewrap{display:flex;align-items:center;position:relative;flex:0 0 auto}
.mmnodewrap > .mmkids{display:flex;flex-direction:column;justify-content:center;position:relative;margin-left:36px;flex:0 0 auto}
.mmkids > .mmnodewrap{padding:7px 0;position:relative}
.mmnodewrap.collapsed > .mmkids{display:none}
.bili-mapview .mmkids{margin:0;padding-left:0;border-left:0}
.bili-mapview .mmnodewrap > .mmkids{margin-left:36px}
.mmnodebox{display:flex;align-items:center;gap:5px;position:relative;flex:0 0 auto}
.mmnode{display:inline-flex;align-items:center;gap:6px;position:relative;border:1px solid rgba(255,255,255,.09);background:linear-gradient(180deg,rgba(28,36,50,.94),rgba(18,25,36,.94));color:#dce5f0;font:inherit;font-size:13.5px;line-height:1.5;padding:8px 12px 8px 13px;border-radius:12px;text-align:left;max-width:210px;word-break:break-word;flex:0 0 auto;box-shadow:0 6px 20px rgba(0,0,0,.28),inset 0 1px 0 rgba(255,255,255,.04)}
.mmnode:before{content:'';position:absolute;left:0;top:9px;bottom:9px;width:2px;border-radius:2px;background:var(--ln,rgba(255,255,255,.12));opacity:.9}
.mmnode .mnode-t{min-width:0;white-space:normal;overflow-wrap:break-word}
.mmnode.root{font-size:15px;font-weight:600;color:#f3e9d6;border-color:rgba(201,175,131,.45);background:linear-gradient(135deg,rgba(201,175,131,.14),rgba(20,27,38,.96));max-width:230px;padding:10px 15px;box-shadow:0 10px 30px rgba(0,0,0,.35),inset 0 1px 0 rgba(255,255,255,.05)}
.mmnode.root:before{display:none}
.mmnode.has-img{flex-direction:column;align-items:flex-start;gap:7px;max-width:220px}
.mmnode.has-img .mmimg{display:block;width:180px;max-width:100%;height:auto;max-height:240px;object-fit:contain;border-radius:9px;border:1px solid rgba(255,255,255,.08);background:#0c1118}
.mmnode.root.has-img{max-width:236px}
.mmnode.root.has-img .mmimg{width:196px}
.mmnode.k-chapter{font-weight:600;color:#e8dcc5}
.mmnode.sel{outline:1px solid rgba(122,179,224,.9);outline-offset:2px;box-shadow:0 0 0 4px rgba(122,179,224,.12),0 8px 24px rgba(0,0,0,.32)}
.mmfold{width:22px;height:22px;flex:0 0 auto;border:1px solid rgba(255,255,255,.12);background:rgba(11,16,24,.92);color:#a9b6c7;font:inherit;font-size:11px;line-height:1;border-radius:50%;padding:0}
.bili-mapview.selftest .mmnode.k-kw:not(.reveal) .mnode-t,
.bili-mapview.selftest .mmnode.k-node:not(.reveal) .mnode-t{color:transparent;background:rgba(255,255,255,.07);border-radius:3px;user-select:none}
.bili-maptools{flex:0 0 auto;padding:8px 10px calc(8px + env(safe-area-inset-bottom));background:rgba(11,16,24,.97);border-top:1px solid rgba(255,255,255,.06)}
.bili-maptools .msel{margin:0 2px 7px;font-size:11px;color:#7f8b9b;line-height:1.5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bili-maptools .mactions{display:flex;align-items:flex-start;gap:6px;overflow-x:auto;padding:0 0 2px;scrollbar-width:none;-webkit-overflow-scrolling:touch}
.bili-maptools .mactions::-webkit-scrollbar{display:none}
.bili-maptools button{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-width:52px;flex:0 0 auto;border:0;background:transparent;color:#b6c2d1;font:inherit;font-size:10.5px;line-height:1.2;padding:4px 4px 3px;border-radius:10px}
.bili-maptools button .mico{width:21px;height:21px;display:block}
.bili-maptools button.primary{color:#e7d5b4}
.bili-maptools button.primary .mico{color:#d8c08a}
.bili-maptools button.danger{color:#cf8f8f}
.bili-maptools button:disabled{opacity:.32}
.bili-maptools button:active{background:rgba(255,255,255,.06)}
.bili-maptools .mapundo{display:flex;align-items:center;gap:10px;margin:0 2px 8px;padding:7px 10px;border-radius:10px;background:rgba(201,175,131,.10);border:1px solid rgba(201,175,131,.16);font-size:11.5px;color:#d6c4a5;line-height:1.4}
.bili-maptools .mapundo span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bili-maptools .mapundo button{display:inline-flex;flex-direction:row;align-items:center;min-width:0;flex:0 0 auto;border:0;background:transparent;color:#e7d5b4;font:inherit;font-size:12px;padding:0 2px;border-radius:6px}
.bili-maptools button{padding:8px 9px;font-size:11.5px}
.mnode-empty,.ol-empty{color:#6f7c8f;opacity:1}
.mmedit{width:140px;max-width:220px;flex:0 0 auto;background:linear-gradient(180deg,rgba(28,36,50,.96),rgba(18,25,36,.96));border:1px solid rgba(122,179,224,.55);border-radius:12px;color:#eef4fb;font:inherit;font-size:13.5px;line-height:1.4;padding:8px 10px;outline:none;box-shadow:0 0 0 3px rgba(122,179,224,.12)}
.oledit{flex:1 1 auto;min-width:0;background:rgba(134,169,206,.08);border:1px solid rgba(134,169,206,.7);border-radius:6px;color:#eef4fb;font:inherit;font-size:14px;line-height:1.5;padding:6px 8px;outline:none}
.mmplus,.olplus{flex:0 0 auto;width:22px;height:22px;border-radius:50%;border:1px solid rgba(201,175,131,.45);background:rgba(201,175,131,.10);color:#ead9b8;font:inherit;font-size:14px;line-height:1;padding:0;text-align:center}
.mmplus{margin-left:4px}
.olplus{width:20px;height:20px;font-size:12px;align-self:center}
.oltree{padding:6px 0 90px}
.olkids{margin-left:12px;padding-left:16px;border-left:1px solid rgba(160,181,205,.38)}
.olnode{position:relative}
.olrow{display:flex;align-items:baseline;gap:8px;padding:8px 4px;border-radius:8px;position:relative}
.olrow.sel{background:rgba(134,169,206,.12)}
.olchev{flex:0 0 auto;width:18px;height:18px;border:0;background:transparent;color:#a9b6c7;font:inherit;font-size:10px;line-height:1;padding:0;text-align:center}
.olchev.off{visibility:hidden}
.oldot{flex:0 0 auto;width:6px;height:6px;margin-top:7px;border-radius:50%;background:var(--txc,#9aa5b2);opacity:.85}
.oltext{flex:1 1 auto;min-width:0;font-size:14px;line-height:1.55;color:#d7dde6;word-break:break-word;white-space:pre-wrap}
.olimg{flex:0 0 auto;width:46px;height:46px;object-fit:cover;border-radius:8px;border:1px solid rgba(255,255,255,.08);margin-left:6px;align-self:center;background:#0c1118}
.olrow.k-chapter .oltext{color:#d0bd96;font-weight:500}
.olrow.root .oltext{font-size:15px;font-weight:600;color:#eadfc8}
.bili-mapview.selftest .olrow.k-kw:not(.reveal) .oltext,
.bili-mapview.selftest .olrow.k-node:not(.reveal) .oltext{color:transparent;background:rgba(255,255,255,.07);border-radius:3px;user-select:none}
.bili-playview{flex:1;min-height:0;display:flex;flex-direction:column;overflow-y:auto;overscroll-behavior:contain;touch-action:pan-y;padding:0 0 26px}
.bili-vwrap{position:relative;flex:0 0 auto;width:100%;background:#000;padding-top:56.25%}
.bili-vwrap video{position:absolute;left:0;top:0;width:100%;height:100%;background:#000;object-fit:contain;-webkit-touch-callout:none;user-select:none}
.bili-ratehint{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:2;background:rgba(0,0,0,.7);color:#fff;font-size:16px;line-height:1;padding:10px 16px;border-radius:999px;pointer-events:none;letter-spacing:.02em}
#biliVideo::cue{font-size:17px;line-height:1.45;color:#fff;background:rgba(0,0,0,.58);text-shadow:0 1px 2px rgba(0,0,0,.9)}
.bili-vload{position:absolute;left:0;right:0;top:50%;transform:translateY(-50%);padding:0 18px;text-align:center;color:#98a4b2;font-size:12px;line-height:1.8;pointer-events:none}
.bili-vload button{pointer-events:auto;margin-top:6px;background:rgba(134,169,206,.15);border:1px solid rgba(134,169,206,.4);border-radius:8px;padding:6px 12px;color:#dce9f7;font:inherit;font-size:12px}
.bili-fsbar{position:absolute;left:0;right:0;top:0;z-index:6;display:flex;justify-content:space-between;gap:8px;padding:10px 12px;pointer-events:none}
.bili-fsbar button{pointer-events:auto;border:1px solid rgba(255,255,255,.22);background:rgba(0,0,0,.6);color:#fff;font:inherit;font-size:12px;line-height:1;padding:10px 13px;border-radius:999px}
.bili-fsnotebox{position:fixed;left:50%;bottom:0;transform:translateX(-50%);width:100%;max-width:760px;z-index:10001;background:rgba(18,20,25,.98);border-top:1px solid rgba(255,255,255,.16);border-radius:14px 14px 0 0;padding:10px 12px calc(10px + env(safe-area-inset-bottom,0px));box-shadow:0 -8px 30px rgba(0,0,0,.55)}
.bili-fsnotehead{font-size:12px;color:#aeb8c4;margin-bottom:6px;line-height:1.5}
.bili-fsnoterow{display:flex;gap:6px;align-items:center}
.bili-fsnoterow input{flex:1;min-width:0;background:#0d0f13;border:1px solid rgba(255,255,255,.18);border-radius:9px;color:#e6ebf1;font:inherit;font-size:15px;padding:9px 10px;outline:none}
.bili-fsnoterow button{border:0;border-radius:9px;background:#2b3440;color:#e6ebf1;font:inherit;font-size:13px;padding:10px 11px;white-space:nowrap}
.bili-fsnoterow button#biliFsNoteSave{background:#7fa6d4;color:#08131f}
.bili-seekhint{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:5;background:rgba(0,0,0,.74);color:#fff;font-size:15px;line-height:1;padding:10px 16px;border-radius:999px;pointer-events:none;letter-spacing:.02em;white-space:nowrap}
.bili-vwrap.fs{position:fixed;left:0;top:0;right:0;bottom:0;width:auto;height:auto;padding-top:0!important;margin:0;z-index:9999;background:#000;border-radius:0}
.bili-vwrap.fs video{width:100%;height:100%;object-fit:contain;border-radius:0}
.bili-vwrap.fs .bili-fsbar{display:flex}
.bili-vwrap.fs .bili-vload{font-size:14px}
.bili-vwrap.note-open{position:fixed;left:0;top:0;right:0;bottom:var(--notebar-h,84px);width:auto;height:auto;padding-top:0!important;margin:0;z-index:9999;background:#000;border-radius:0}
.bili-vwrap.note-open video{width:100%;height:100%;object-fit:contain;border-radius:0}
.bili-pinfo{padding:12px 16px 0}
.bili-vmark{padding:0 0 8px}
.bili-vmarktrack{position:relative;height:22px;cursor:pointer;touch-action:manipulation}
.bili-vmarktrack:before{content:'';position:absolute;left:0;right:0;top:50%;height:3px;margin-top:-1.5px;background:rgba(255,255,255,.09);border-radius:2px}
.bili-vmarkfill{position:absolute;left:0;top:50%;height:3px;margin-top:-1.5px;background:rgba(201,175,131,.55);border-radius:2px;max-width:100%;pointer-events:none}
.bili-vmarkdots{position:absolute;inset:0;pointer-events:none}
.bili-vmarkdot{position:absolute;top:50%;width:20px;height:20px;margin:-10px 0 0 -10px;border:0;background:transparent;padding:0;pointer-events:auto;cursor:pointer}
.bili-vmarkdot:before{content:'';position:absolute;left:50%;top:50%;width:9px;height:9px;margin:-4.5px 0 0 -4.5px;border-radius:50%;background:#d9b57e;border:2px solid #0d1014;box-shadow:0 0 0 1px rgba(217,181,126,.55)}
.bili-vtitle{font-size:15px;font-weight:600;line-height:1.55;color:var(--fg);letter-spacing:.01em;margin:0 0 6px}
.bili-vmeta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;font-size:11px;color:#7f8b9b;line-height:1.6;margin:0 0 8px}
.bili-vmeta .dot{color:rgba(255,255,255,.18)}
.bili-vmeta .who{color:#b9a985}
.bili-vdesc{font-size:12px;color:#8f98a5;line-height:1.8;margin:0 0 6px;white-space:pre-wrap;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.bili-vdesc.open{display:block;-webkit-line-clamp:unset}
.bili-descbtn{display:block;border:0;background:none;color:#8ea2b8;font:inherit;font-size:11px;padding:0 0 10px;letter-spacing:.02em}
.bili-vacts{display:flex;flex-wrap:nowrap;gap:6px;overflow-x:auto;margin:0 0 12px;padding:0 0 2px;scrollbar-width:none;-webkit-overflow-scrolling:touch}
.bili-vacts::-webkit-scrollbar{display:none}
.bili-chipbtn{flex:0 0 auto;white-space:nowrap;border:1px solid rgba(255,255,255,.07);background:rgba(255,255,255,.035);border-radius:999px;padding:7px 12px;
  color:#c9d1db;font:inherit;font-size:12px;line-height:1.4;text-decoration:none}
.bili-chipbtn.on{background:rgba(134,169,206,.14);border-color:rgba(134,169,206,.45);color:#dce9f7}
.bili-chipbtn:disabled{opacity:.45}
.bili-rowlabel{font-size:10.5px;color:var(--gold);letter-spacing:.14em;margin:2px 0 6px}
.bili-chipLine{display:flex;gap:6px;overflow-x:auto;padding:0 0 12px;scrollbar-width:none}
.bili-partshead{display:flex;align-items:center;gap:8px;width:100%;border:0;background:transparent;padding:4px 0 6px;color:var(--fg);font:inherit;text-align:left}
.bili-partshead .bili-rowlabel{margin:0;flex:0 0 auto}
.bili-partcur{flex:1;min-width:0;font-size:11.5px;color:var(--mid);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bili-partschev{flex:0 0 auto;color:var(--dim);font-size:12px}
.bili-partlist{display:flex;flex-direction:column;gap:5px;margin:2px 0 12px}
.bili-partrow{display:flex;gap:8px;align-items:flex-start;width:100%;text-align:left;border:1px solid rgba(255,255,255,.07);background:rgba(255,255,255,.02);border-radius:9px;padding:7px 9px;color:#c6cfda;font:inherit}
.bili-partrow.on{border-color:rgba(134,169,206,.45);background:rgba(134,169,206,.1);color:#e2edf9}
.bili-partno{flex:0 0 auto;font-family:ui-monospace,Menlo,monospace;font-size:10.5px;color:var(--accent);padding-top:1px;white-space:nowrap}
.bili-parttitle{flex:1;min-width:0;font-size:12px;line-height:1.5;word-break:break-word}
.bili-chipLine::-webkit-scrollbar{display:none}
.bili-vchip{flex:0 0 auto;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
  border:1px solid rgba(255,255,255,.075);background:rgba(255,255,255,.04);border-radius:8px;padding:6px 10px;color:#aeb7c3;font:inherit;font-size:11.5px}
.bili-vchip.on{background:rgba(134,169,206,.16);border-color:rgba(134,169,206,.5);color:#e1edf9}
.bili-vchip.cur{background:rgba(201,175,131,.14);border-color:rgba(201,175,131,.45);color:#eadfc8}
.bili-vchip .t{color:#7b8795;font-size:10px;margin-right:5px;font-family:ui-monospace,Menlo,monospace}
.bili-qhint{font-size:10.5px;color:var(--dim);line-height:1.6;margin:0 0 10px}
.bili-quicknote{padding:0 0 10px;margin:0 0 8px;border-bottom:1px solid var(--line)}
.bili-notesbox{border-top:1px solid var(--line);margin:2px 0 0;padding:12px 0 0}
.bili-notehead{display:flex;align-items:center;gap:10px;margin:0 0 8px}
.bili-noteadd{border:1px solid rgba(201,175,131,.45);background:rgba(201,175,131,.1);border-radius:9px;padding:7px 12px;color:#eadfc8;font:inherit;font-size:12px}
.bili-notehint{font-size:11px;color:var(--dim);line-height:1.5}
.bili-noteform{display:flex;gap:6px;margin:0 0 8px}
.bili-noteform input{flex:1;min-width:0;background:var(--panel2);border:1px solid var(--line2);border-radius:9px;padding:8px 10px;color:var(--fg);font:inherit;font-size:13px;outline:none}
.bili-noteform input:focus{border-color:rgba(201,175,131,.5)}
.bili-noteform button{border:0;border-radius:8px;padding:0 10px;font:inherit;font-size:12px}
#biliNoteSave{background:var(--gold);color:#1b160d;font-weight:600}
#biliNoteCancel{background:transparent;border:1px solid var(--line2);color:var(--dim)}
.bili-vnotes .bili-nrow{padding:6px 0;border-bottom:1px solid rgba(255,255,255,.045)}
.bili-vnotes .bili-nrow:last-child{border-bottom:0}
.bili-next{display:flex;align-items:center;gap:10px;margin:14px 0 0;padding:10px 12px;border:1px solid var(--line);border-radius:12px;background:rgba(255,255,255,.025)}
.bili-next .nt{flex:1;min-width:0;font-size:10.5px;color:var(--dim);line-height:1.5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bili-next .nt b{display:block;font-size:12px;color:#cfd6e0;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bili-next button{border:1px solid rgba(255,255,255,.09);background:rgba(255,255,255,.04);border-radius:8px;padding:6px 9px;color:#b6bfca;font:inherit;font-size:11.5px}
.bili-next button:disabled{opacity:.35}
.bili-next button.primary{background:rgba(134,169,206,.16);border-color:rgba(134,169,206,.4);color:#dbe7f4}
.bili-modal{position:fixed;inset:0;z-index:130;background:rgba(0,0,0,.58);display:flex;align-items:flex-end;justify-content:center}
.bili-modal.trans{background:transparent;pointer-events:none}
.bili-modal.trans .bili-modalcard{max-height:calc(var(--appvh,100dvh) * .64);pointer-events:auto}
.bili-modal.trans .bili-subbox{max-height:36vh}
.bili-flashbox{margin:14px 0 4px;text-align:center}
.bili-flashtime{font-size:40px;font-weight:300;letter-spacing:.06em;color:var(--fg);font-variant-numeric:tabular-nums;line-height:1.2}
.bili-flashbtns{display:flex;justify-content:center;gap:8px;flex-wrap:wrap;margin-top:10px}
.bili-flashok{font-size:17px;color:var(--gold);letter-spacing:.08em;margin-bottom:4px}
.bili-flashsub{font-size:12px;color:var(--dim);line-height:1.7}
.bili-modalcard{width:100%;max-width:600px;max-height:calc(var(--appvh,100dvh) * .88);overflow-y:auto;overscroll-behavior:contain;
  background:var(--panel);border-top:1px solid var(--line);border-radius:20px 20px 0 0;
  padding:18px 16px calc(18px + env(safe-area-inset-bottom))}
.bili-mhd{display:flex;align-items:center;gap:10px;margin:0 0 12px}
.bili-mt{flex:1;font-size:15px;font-weight:600;letter-spacing:.03em}
.bili-mhsub{font-size:11px;color:var(--dim);margin:-6px 0 10px;line-height:1.7}
.bili-mx{width:30px;height:30px;border:0;background:transparent;color:var(--dim);font-size:19px;padding:0;line-height:1}
.bili-mbody{font-size:12.8px;color:#b8c1cd;line-height:1.9}
.bili-mbody p{margin:0 0 12px}
.bili-mbody b{color:var(--fg)}
.bili-mbtns{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0 0}
.bili-mbtn{border:1px solid rgba(255,255,255,.09);background:rgba(255,255,255,.04);border-radius:9px;padding:8px 12px;color:#c6cfda;font:inherit;font-size:12px}
.bili-mbtn.primary{background:rgba(134,169,206,.16);border-color:rgba(134,169,206,.42);color:#dce9f7}
.bili-qrbox{width:230px;max-width:74vw;margin:6px auto 12px;padding:12px;border-radius:14px;background:#fff;display:flex;align-items:center;justify-content:center;min-height:180px}
.bili-qrbox img{display:block;width:100%;height:auto;image-rendering:pixelated}
.bili-qrstatus{text-align:center;font-size:12px;color:var(--mid);line-height:1.7;min-height:24px}
.bili-loginNote{font-size:11px;color:var(--dim);line-height:1.8;margin:10px 0 0}
.bili-subhead{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 8px}
.bili-sublangs{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 9px}
.bili-subbox{max-height:46vh;overflow-y:auto;border-top:1px solid var(--line);border-bottom:1px solid var(--line);padding:4px 0;margin:0 0 10px;overscroll-behavior:contain}
.bili-treader{padding:2px 0 6px}
.bili-tpara{font-size:15px;line-height:1.95;color:#d2d8e2;margin:0 0 16px;letter-spacing:.01em}
.bili-tpara:last-child{margin-bottom:4px}
.bili-tsent{display:block;padding:5px 8px;margin:0 -8px 3px;border-radius:6px;cursor:pointer;-webkit-tap-highlight-color:transparent;transition:background .12s,color .12s}
.bili-tsent:active{background:rgba(134,169,206,.16)}
.bili-tsent.on{background:rgba(134,169,206,.24);color:#fff}
.bili-tsent.on:active{background:rgba(134,169,206,.3)}
.bili-subline{display:flex;gap:8px;align-items:flex-start;padding:6px 2px;border-bottom:1px solid rgba(255,255,255,.04);cursor:pointer}
.bili-subline:last-child{border-bottom:0}
.bili-subltime{flex:0 0 auto;border:0;background:rgba(134,169,206,.1);color:var(--accent);font:inherit;font-size:10.5px;font-family:ui-monospace,Menlo,monospace;padding:2px 5px;border-radius:4px}
.bili-subltext{flex:1;min-width:0;font-size:12.3px;line-height:1.65;color:#c9d1dc}
.bili-subladd{flex:0 0 auto;border:1px solid rgba(201,175,131,.35);background:rgba(201,175,131,.08);color:#d9c9ab;font:inherit;font-size:10.5px;border-radius:6px;padding:2px 6px}
.bili-subempty{padding:18px 2px;font-size:12.5px;color:var(--mid);line-height:1.9;text-align:center}
.bili-subsearch{display:flex;gap:6px;margin:0 0 8px}
.bili-subsearch input{flex:1;min-width:0;background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:8px 11px;color:var(--fg);font:inherit;font-size:12.5px;outline:none}
.bili-subsearch input:focus{border-color:rgba(134,169,206,.5)}
.bili-subsearch button{flex:0 0 auto;border:1px solid rgba(201,175,131,.35);background:rgba(201,175,131,.08);border-radius:10px;padding:0 11px;color:#eadfc8;font:inherit;font-size:12px;white-space:nowrap}
.bili-subsearch button:disabled{opacity:.5}
.bili-aibox{margin:0 0 10px;border:1px solid rgba(134,169,206,.25);border-radius:10px;padding:8px 10px;background:rgba(134,169,206,.06)}
.bili-aistat{font-size:12px;color:var(--mid);line-height:1.7}
.bili-airow{display:flex;gap:8px;align-items:flex-start;width:100%;text-align:left;border:0;background:transparent;padding:5px 0;color:inherit;font:inherit}
.bili-airow .t{flex:0 0 auto;color:var(--accent);font-family:ui-monospace,Menlo,monospace;font-size:11px}
.bili-airow .x{flex:1;min-width:0;font-size:12px;color:#c7d2df;line-height:1.6;word-break:break-word}
.bili-exportmenu{display:flex;flex-direction:column;gap:6px;margin:0 0 10px}
.bili-exportopt{display:flex;flex-direction:column;gap:2px;align-items:flex-start;text-align:left;width:100%;border:1px solid rgba(255,255,255,.08);background:rgba(255,255,255,.025);border-radius:10px;padding:8px 10px;color:inherit;font:inherit}
.bili-exportopt b{font-size:12px;color:#dfe7f0;font-weight:600}
.bili-exportopt span{font-size:10.5px;color:var(--dim);line-height:1.5}
.bili-exportwhere{font-size:10.5px;color:var(--dim);line-height:1.7;padding:2px 2px 0}
.bili-authorlink{border:0;background:transparent;padding:0;margin:0;color:var(--mid);font:inherit;font-size:inherit;line-height:inherit;text-decoration:underline dotted rgba(255,255,255,.22);text-underline-offset:2px}
.bili-authorbar{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 0 9px;padding:7px 9px;border:1px solid rgba(201,175,131,.25);border-radius:9px;background:rgba(201,175,131,.06);font-size:11px;color:#d8c39a;line-height:1.5}
.bili-authorbar>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bili-authorbar .bili-followbtn{padding:4px 8px}
.bili-authorbar button{border:0;background:transparent;color:var(--accent);font:inherit;font-size:11px;padding:0;white-space:nowrap}
.bili-authorsearch{display:flex;gap:6px;align-items:center;margin:0 0 9px}
.bili-authorsearch input{flex:1;min-width:0;background:var(--panel2);border:1px solid var(--line);border-radius:10px;padding:9px 11px;color:var(--fg);font:inherit;font-size:12.5px;outline:none}
.bili-authorsearch input:focus{border-color:rgba(134,169,206,.45)}
.bili-authorsearch button{flex:0 0 auto;border:1px solid var(--line);background:transparent;color:var(--dim);border-radius:10px;padding:0 10px;height:36px;font:inherit;font-size:12px}
#biliAuthorGo{background:rgba(134,169,206,.16);border-color:rgba(134,169,206,.45);color:#dce9f7}
.bili-authorcats{margin:0 0 9px}
.bili-authorcats .bili-rowlabel{margin:0 0 6px}
.bili-authorcatmore{color:var(--gold) !important;border-color:rgba(201,175,131,.35) !important}
.bili-catsnote{font-size:10.5px;color:var(--dim);line-height:1.6;margin-top:5px}
.bili-catsmore{border:0;background:transparent;padding:0;font-family:inherit;color:var(--accent);text-align:left;cursor:pointer}
.bili-collbox{display:flex;flex-direction:column;gap:8px;margin:0 0 10px}
.bili-collcard{display:flex;gap:10px;align-items:center;width:100%;text-align:left;border:1px solid rgba(255,255,255,.07);background:rgba(255,255,255,.02);border-radius:11px;padding:8px;color:inherit;font:inherit}
.bili-collcov{position:relative;flex:0 0 auto;width:96px;height:54px;border-radius:8px;overflow:hidden;background:var(--panel2);display:block;color:var(--dim);font-size:10px;text-align:center;line-height:54px}
.bili-collcov img{position:absolute;left:0;top:0;width:100%;height:100%;object-fit:cover}
.bili-collinfo{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.bili-collinfo b{font-size:12.5px;line-height:1.45;font-weight:500;color:var(--fg);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.bili-collinfo span{font-size:10.5px;color:var(--dim);line-height:1.5}
.bili-collmore{display:block;width:100%;border:1px solid var(--line);background:var(--panel2);color:var(--fg);border-radius:10px;padding:9px;font:inherit;font-size:12px;margin-top:8px}
.bili-collmore:disabled{opacity:.55}
.bili-userrow{display:flex;align-items:center;gap:10px;width:100%;text-align:left;border:0;border-bottom:1px solid rgba(255,255,255,.05);background:transparent;padding:10px 2px;color:inherit;font:inherit;cursor:pointer}
.bili-userfollow{flex:0 0 auto;padding:4px 8px;font-size:10.5px}
.bili-uavatar{position:relative;flex:0 0 auto;width:44px;height:44px;border-radius:50%;overflow:hidden;background:var(--panel2);border:1px solid var(--line);display:flex;align-items:center;justify-content:center;color:var(--dim);font-size:10px}
.bili-uavatar img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.bili-uinfo{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.bili-uname{font-size:13px;color:#e7e2d9;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bili-usign{font-size:11px;color:var(--dim);line-height:1.5;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word}
.bili-umeta{font-size:10.5px;color:#8b93a0}
.bili-uarrow{flex:0 0 auto;color:var(--dim);font-size:20px;line-height:1}
 .bili-topicbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;position:sticky;top:0;z-index:4;margin:0 0 10px;padding:8px 10px;border:1px solid rgba(201,175,131,.25);border-radius:10px;background:var(--panel);font-size:11.5px;color:#d8c39a;line-height:1.5;box-shadow:0 8px 14px -12px rgba(0,0,0,.8)}
.bili-topicbar span{flex:1;min-width:120px}
.bili-topicgo{border:1px solid rgba(134,169,206,.45);background:rgba(134,169,206,.14);color:#dce9f7;border-radius:8px;padding:6px 9px;font:inherit;font-size:11.5px}
.bili-topicclear{border:0;background:transparent;color:var(--dim);font:inherit;font-size:11px;padding:6px 2px}
.bili-topiccard{border:1px solid rgba(255,255,255,.07);border-radius:12px;padding:10px;margin:0 0 10px;background:rgba(255,255,255,.02)}
.bili-topichd{display:flex;gap:9px;align-items:center}
.bili-topicwho{flex:1;min-width:0;display:flex;align-items:center;gap:9px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;padding:0}
.bili-topicpick{flex:0 0 auto;border:1px solid rgba(134,169,206,.35);background:rgba(134,169,206,.08);color:#cfe0f0;border-radius:999px;padding:5px 9px;font:inherit;font-size:11px}
.bili-topicpick.on{border-color:rgba(201,175,131,.5);background:rgba(201,175,131,.15);color:#ecd9b6}
.bili-topicrow{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:8px 0 2px;font-size:11px;color:var(--dim)}
.bili-topicactions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.bili-topicopen{border:0;background:transparent;color:var(--accent);font:inherit;font-size:11px;padding:2px 0;white-space:nowrap}
.bili-topicvids{display:flex;flex-direction:column;gap:6px;margin-top:5px}
.bili-topicvid{display:flex;align-items:flex-start;gap:8px;border-top:1px solid rgba(255,255,255,.04);padding-top:7px}
.bili-topicthumb{flex:0 0 auto;width:104px;border:0;padding:0;display:block;cursor:pointer}
.bili-topicinfo{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.bili-topictitle{flex:1;min-width:0;text-align:left;border:0;background:transparent;color:#c8d2de;font:inherit;font-size:12px;line-height:1.55;padding:0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.bili-topicvmeta{font-size:10px;color:#697481;line-height:1.4}
.bili-topicadd{flex:0 0 auto;width:24px;height:24px;border:1px solid rgba(201,175,131,.3);background:rgba(201,175,131,.06);color:#d9c9ab;border-radius:7px;font:inherit;font-size:13px;line-height:1;padding:0}
.bili-topicadd.on{background:rgba(134,169,206,.16);border-color:rgba(134,169,206,.4);color:#dbe7f4}
.bili-topicexpand{display:block;width:100%;border:0;background:transparent;color:var(--accent);font:inherit;font-size:11px;text-align:left;padding:5px 0 0}
.bili-followbtn{border:1px solid rgba(201,175,131,.35);background:rgba(201,175,131,.08);color:#ecd9b6;border-radius:999px;padding:4px 9px;font:inherit;font-size:11px;line-height:1.4;white-space:nowrap}
.bili-followbtn.on{border-color:rgba(134,169,206,.35);background:rgba(134,169,206,.08);color:#bfd4e9}
.bili-topicfollow{padding:2px 7px;font-size:10.5px}
.bili-followguide{display:flex;align-items:center;gap:9px;width:100%;text-align:left;border:1px dashed rgba(255,255,255,.13);border-radius:11px;padding:9px 10px;background:rgba(255,255,255,.015);color:inherit;font:inherit;margin:0 0 10px}
.bili-followplus{flex:0 0 auto;width:34px;height:34px;border-radius:50%;display:grid;place-items:center;border:1px solid rgba(201,175,131,.35);color:#d8c39a;background:rgba(201,175,131,.07);font-size:18px;line-height:1}
.bili-followguidtxt{display:flex;flex-direction:column;gap:3px;min-width:0}
.bili-followguidtxt b{font-size:12.5px;color:#dfe6ef;font-weight:500}
.bili-followguidtxt i{font-size:10.5px;color:var(--dim);font-style:normal;line-height:1.5}
.bili-followsec{margin:0 0 10px}
.bili-followhd{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 0 6px}
.bili-followhd .bili-rowlabel{margin:0}
.bili-followtip{font-size:10px;color:#626c78}
.bili-followstrip{display:flex;gap:12px;overflow-x:auto;padding:2px 0 4px;scrollbar-width:none}
.bili-followstrip::-webkit-scrollbar{display:none}
.bili-fuser{flex:0 0 auto;width:64px}
.bili-fopen{display:flex;flex-direction:column;align-items:center;gap:4px;width:100%;border:0;background:transparent;color:inherit;font:inherit;padding:0}
.bili-favatar{width:48px;height:48px}
.bili-fname{display:block;width:100%;font-size:11px;color:#c7d0db;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.4}
.bili-batchnow{font-size:12px;color:var(--mid);line-height:1.75;margin:0 0 8px}
.bili-batchlog{font-size:11.8px;color:#aab5c1;line-height:1.75;white-space:pre-wrap;max-height:300px;overflow-y:auto;background:rgba(255,255,255,.025);border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin:0 0 10px}
@media (max-width:380px){
  .bili-thumb{width:108px}
  .bili-topicthumb{width:88px}
  .bili-ititle{font-size:13px}
  .bili-tabs{gap:20px}
}
`;
  var style = document.createElement('style');
  style.id = 'biliStyle';
  style.textContent = CSS;
  document.head.appendChild(style);
  if(NO_BILI){
    var webStyle = document.createElement('style');
    webStyle.textContent = '#biliPage.web-no-bili #biliTabs,#biliPage.web-no-bili #biliSearchWrap,#biliPage.web-no-bili #biliSearchModes,#biliPage.web-no-bili #biliGuide,#biliPage.web-no-bili #biliAcct,#biliPage.web-no-bili #biliSet,#biliPage.web-no-bili #biliPaneNotes>.bili-paneTitle{display:none!important} #biliPage.web-no-bili .bili-hd{padding-bottom:10px}';
    document.head.appendChild(webStyle);
  }

  PAGE_EL = document.createElement('div');
  PAGE_EL.id = 'biliPage';
  PAGE_EL.innerHTML = `
    <div class="bili-hd">
      <button class="bili-back" id="biliBack" type="button" aria-label="返回">‹</button>
      <div class="bili-hdmid">
        <div class="bili-title" id="biliTitle">看网课</div>
        <div class="bili-sub" id="biliSub">只搜学习内容，不看娱乐推荐</div>
      </div>
      <button class="bili-hdbtn" id="biliGuide" type="button">怎么听</button>
      <button class="bili-hdbtn" id="biliAcct" type="button">账号</button>
    </div>

    <div class="bili-searchwrap" id="biliSearchWrap">
      <div class="bili-searchbox">
        <input id="biliQ" type="search" autocomplete="off" spellcheck="false" placeholder="输入课程名，如 高数">
        <button class="bili-qclear" id="biliQClear" type="button" aria-label="清空" hidden>×</button>
      </div>
      <button class="bili-gobtn" id="biliGo" type="button">搜索</button>
    </div>

    <div class="bili-smodes" id="biliSearchModes">
      <button class="bili-smode on" data-smode="video" type="button">按课程</button>
      <button class="bili-smode" data-smode="user" type="button">按UP主</button>
      <button class="bili-smode" data-smode="topic" type="button">按主题</button>
    </div>

    <div class="bili-tabs" id="biliTabs">
      <button class="bili-tab on" data-tab="search" type="button">找课</button>
      <button class="bili-tab" data-tab="picked" type="button">待看<span class="bili-tabn" id="biliPickedN"></span></button>
      <button class="bili-tab" data-tab="notes" type="button">导图<span class="bili-tabn" id="biliNotesN"></span></button>
      <button class="bili-filterbtn" id="biliFilterToggle" type="button">筛选</button>
    </div>

    <div class="bili-body" id="biliBody">
      <div class="bili-pane" id="biliPaneSearch">
        <div id="biliFilterBox" hidden>
          <div class="bili-filters" id="biliFilters"></div>
          <div class="bili-panel" id="biliFilterPanel" hidden></div>
          <div class="bili-fhint" id="biliFilterHint" hidden></div>
        </div>
        <div class="bili-results" id="biliResults"></div>
        <button class="bili-more" id="biliMore" type="button" hidden>加载更多</button>
        <div class="bili-footnote" id="biliFootnote"></div>
      </div>
      <div class="bili-pane" id="biliPanePicked" hidden></div>
      <div class="bili-pane" id="biliPaneNotes" hidden></div>
    </div>

    <div class="bili-bar" id="biliBar" hidden>
      <div class="btxt" id="biliBarTxt"></div>
      <button class="bili-textbtn" id="biliBarClear" type="button">清空</button>
      <button class="bili-start" id="biliStart" type="button">开始看</button>
    </div>

    <div class="bili-playview" id="biliPlayView" hidden>
      <div class="bili-vwrap" id="biliVWrap">
        <video id="biliVideo" controls playsinline preload="metadata"></video>
        <div class="bili-vload" id="biliVideoLoad">正在准备视频…</div>
        <div class="bili-ratehint" id="biliRateHint" hidden>2x 快进中</div>
        <div class="bili-fsbar" id="biliFsBar" hidden>
          <button id="biliFsNoteBtn" type="button">＋ 关键词</button>
          <button id="biliFsExit" type="button">退出全屏</button>
        </div>
        <div class="bili-fsnotebox" id="biliFsNoteForm" hidden>
          <div class="bili-fsnotehead" id="biliFsNoteTime">记关键词</div>
          <div class="bili-fsnoterow">
            <input id="biliFsNoteText" type="text" maxlength="80" placeholder="只记几个字，如 原电池">
            <button id="biliFsNoteSave" type="button">记</button>
            <button id="biliFsNoteCancel" type="button">取消</button>
          </div>
        </div>
        <div class="bili-seekhint" id="biliSeekHint" hidden></div>
      </div>
      <div class="bili-pinfo">
        <div class="bili-vmark" id="biliVMark" hidden>
          <div class="bili-vmarktrack" id="biliVMarkTrack" title="点进度条跳转；圆点是关键词位置">
            <div class="bili-vmarkfill" id="biliVMarkFill"></div>
            <div class="bili-vmarkdots" id="biliVMarkDots"></div>
          </div>
        </div>
        <div class="bili-quicknote">
          <div class="bili-notehead">
            <button class="bili-noteadd" id="biliNoteAdd" type="button">＋ 关键词</button>
            <span class="bili-notehint" id="biliNoteTime"></span>
          </div>
          <div class="bili-noteform" id="biliNoteForm" hidden>
            <input id="biliNoteText" type="text" maxlength="80" placeholder="只记几个字，如 原电池">
            <button id="biliNoteSave" type="button">记关键词</button>
            <button id="biliNoteCancel" type="button">取消</button>
          </div>
        </div>
        <div class="bili-vtitle" id="biliVTitle"></div>
        <div class="bili-vmeta" id="biliVMeta"></div>
        <div class="bili-vdesc" id="biliVDesc" hidden></div>
        <button class="bili-descbtn" id="biliVDescMore" type="button" hidden>展开简介</button>
        <div class="bili-vacts">
          <button class="bili-chipbtn" id="biliVAdd" type="button">＋ 待看</button>
          <button class="bili-chipbtn" id="biliVCC" type="button">字幕</button>
          <button class="bili-chipbtn" id="biliVTranscript" type="button">文字稿</button>
          <button class="bili-chipbtn" id="biliVFlash" type="button">闪回</button>
          <button class="bili-chipbtn" id="biliVMap" type="button">导图</button>
          <button class="bili-chipbtn" id="biliVOpen" type="button">在 B 站打开</button>
        </div>
        <div class="bili-notesbox" id="biliNotesBox" hidden>
          <div class="bili-vnotes" id="biliVNotes"></div>
        </div>
        <div id="biliQualityRow" hidden></div>
        <div id="biliPartsRow" hidden></div>
        <div id="biliChaptersRow" hidden></div>
        <div class="bili-next" id="biliNextWrap" hidden>
          <div class="nt"><b id="biliNextTitle"></b><span id="biliNextSub"></span></div>
          <button id="biliPrevBtn" type="button">上一个</button>
          <button id="biliNextBtn" class="primary" type="button">下一个</button>
        </div>
      </div>
    </div>

    <div class="bili-mapview" id="biliMapView" hidden>
      <div class="bili-mapbar">
        <button class="mback" id="biliMapBack" type="button" aria-label="返回">‹</button>
        <div class="mttl" id="biliMapTitle"></div>
        <button class="mbtn" id="biliMapViewMode" type="button">大纲</button>
        <button class="mbtn" id="biliMapSelftest" type="button">自测</button>
      </div>
      <div class="bili-mapcanvas" id="biliMapCanvas"></div>
      <div class="bili-maptools" id="biliMapTools"></div>
      <div class="bili-mapimgsheet" id="biliMapImgSheet" hidden>
        <div class="bili-mapimgcard">
          <div class="bili-mapimgtitle" id="biliMapImgTitle">加图片</div>
          <button type="button" data-imgact="gallery">从相册选</button>
          <button type="button" data-imgact="camera">拍照</button>
          <button type="button" class="remove" id="biliMapImgRemove" data-imgact="remove" hidden>去掉图片</button>
          <button type="button" class="cancel" data-imgact="cancel">取消</button>
        </div>
      </div>
    </div>

    <div class="bili-modal" id="biliModal" hidden>
      <div class="bili-modalcard" id="biliModalCard"></div>
    </div>
  `;
  document.body.appendChild(PAGE_EL);
  if(NO_BILI) PAGE_EL.classList.add('web-no-bili');

  /* 导航按钮（自包含注入，index.html 只需要加两行 script） */
  (function(){
    var nav = document.querySelector('.hnav');
    if(nav && !NO_BILI && !document.getElementById('btnBili')){
      var b = document.createElement('button');
      b.className = 'hnavbtn'; b.id = 'btnBili'; b.type = 'button'; b.textContent = '看网课';
      nav.appendChild(b);
    }
    if(nav && !document.getElementById('btnMapHome')){
      var mb = document.createElement('button');
      mb.className = 'hnavbtn'; mb.id = 'btnMapHome'; mb.type = 'button'; mb.textContent = '导图';
      var bb = NO_BILI ? null : document.getElementById('btnBili');
      if(bb) nav.insertBefore(mb, bb); else nav.appendChild(mb);
    }
    if(nav && !nav.querySelector('.hnavtools')){
      var tm = document.getElementById('btnMapHome');
      var tb = NO_BILI ? null : document.getElementById('btnBili');
      if(tm || tb){
        var tw = document.createElement('div');
        tw.className = 'hnavtools';
        nav.appendChild(tw);
        if(tm) tw.appendChild(tm);
        if(tb) tw.appendChild(tb);
      }
    }
  })();

  /* ---------------- 账号状态 ---------------- */
  function updateAcct(){
    var b = Q('#biliAcct'); if(!b) return;
    b.textContent = ST.user ? '已登录' : '账号';
    b.classList.toggle('logged', !!ST.user);
  }
  function refreshLogin(){
    if(!canLogin()){ ST.user = null; ST.userChecked = true; updateAcct(); return Promise.resolve(null); }
    return biliGet('https://api.bilibili.com/x/web-interface/nav', 12000).then(function(t){
      var j = JSON.parse(t), d = j.data || {};
      cacheWbiFromNav(d);
      ST.user = d.isLogin ? { mid:d.mid, uname:d.uname || '' } : null;
      ST.userChecked = true; updateAcct();
      return ST.user;
    }).catch(function(){ ST.userChecked = true; updateAcct(); return ST.user; });
  }

  /* ---------------- 筛选 ---------------- */
  var FILTDEF = {
    order:{ title:'排序', opts:ORDERS },
    dur:{ title:'时长', opts:DURS },
    time:{ title:'时间', opts:TIMES },
    range:{ title:'分区', opts:RANGES }
  };
  function labelOf(arr, v){ for(var i=0;i<arr.length;i++) if(arr[i].v === v) return arr[i].l; return v; }
  function renderFilters(){
    var box = Q('#biliFilters'); if(!box) return;
    var f = ST.filters;
    var items = [
      {k:'order', t:'排序 ' + labelOf(ORDERS, f.order)},
      {k:'dur', t:'时长 ' + labelOf(DURS, f.dur)},
      {k:'time', t:'时间 ' + labelOf(TIMES, f.time)},
      {k:'range', t:'分区 ' + labelOf(RANGES, f.range)}
    ];
    var html = items.map(function(it){
      return '<button class="bili-fbtn' + (ST.filterPanel === it.k ? ' on' : '') +
        '" data-fk="' + it.k + '" type="button">' + ee(it.t) + '<span class="ar">▾</span></button>';
    }).join('');
    box.innerHTML = html;
    renderFilterPanel();
    renderFilterToggle();
  }
  function renderFilterPanel(){
    var box = Q('#biliFilterPanel'); if(!box) return;
    var def = FILTDEF[ST.filterPanel];
    if(!def){ box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    var cur = String(ST.filters[ST.filterPanel]);
    box.innerHTML = '<div class="bili-plabel">' + ee(def.title) + '</div><div class="bili-opts">' +
      def.opts.map(function(o){
        return '<button class="bili-opt' + (String(o.v) === cur ? ' on' : '') + '" data-fopt="' + ee(o.v) + '" type="button">' + ee(o.l) + '</button>';
      }).join('') + '</div>';
  }
  function filterChanged(){
    saveFilters();
    renderFilters();
    if(ST.q) searchNow(ST.q, true);
  }
  function activeFilterCount(){
    var f = ST.filters, n = 0;
    if(f.order !== 'totalrank') n++;
    if(f.dur !== '0') n++;
    if(f.time !== '0') n++;
    if(f.range !== '208') n++;
    return n;
  }
  function renderFilterToggle(){
    if(ST.searchMode !== 'video'){ ST.filterBoxOpen = false; ST.filterPanel = ''; }
    var box = Q('#biliFilterBox');
    if(box) box.hidden = !ST.filterBoxOpen;
    var b = Q('#biliFilterToggle'); if(!b) return;
    b.hidden = !(ST.tab === 'search' && ST.view === 'main' && ST.searchMode === 'video');
    var n = activeFilterCount();
    b.innerHTML = '筛选' + (n ? '<span class="n">' + n + '</span>' : '');
    b.classList.toggle('on', ST.filterBoxOpen || n > 0);
  }
  function renderSearchModes(){
    var box = Q('#biliSearchModes'); if(!box) return;
    box.querySelectorAll('.bili-smode').forEach(function(b){
      b.classList.toggle('on', b.dataset.smode === ST.searchMode);
    });
    var inp = Q('#biliQ');
    if(inp) inp.placeholder = ST.searchMode === 'user' ? '输入UP主名字' : (ST.searchMode === 'topic' ? '输入主题，推荐有名的UP主' : '输入课程名，如 高数');
  }
  function toggleFilterBox(open){
    ST.filterBoxOpen = (open === undefined) ? !ST.filterBoxOpen : !!open;
    if(!ST.filterBoxOpen) ST.filterPanel = '';
    renderFilters();
  }

  /* ---------------- 搜索结果 ---------------- */
  var BAN_RE = /(游戏实况|实况|鬼畜|搞笑|沙雕|整活|恶搞|综艺|追剧|吃播|探店|开箱|vlog|颜值|美女|帅哥|女团|男团|饭圈|八卦|演唱会|街舞|翻唱|游戏解说|开黑|王者荣耀|和平精英|原神|崩坏|英雄联盟|直播回放|电影解说|番剧|动画片|电视剧|短剧|相声|脱口秀|萌宠|宠物日常)/i;
  /* 分区对了，但内容是“骂醒/听劝/吐槽”一类观点视频，不是课程，也挡掉 */
  var FLUFF_RE = /(骂醒|听劝|说点实话|大实话|吐槽|怒怼|揭秘|内幕|割韭菜|智商税|真香|翻车|争议|凭什么|值不值|值得吗|有必要吗|别学|快跑)/i;
  /* 大类过滤：只保留学习相关分区，按 B 站自己的分区名/分区号判断。
     数码（手机/器材测评）不属于学习，直接排除；不靠标题关键词“抢救”非学习分区的视频。 */
  var STUDY_TYPES = {
    '知识':1,
    '校园学习':1, '科学科普':1, '社科·法律·心理':1, '人文历史':1, '财经商业':1,
    '职业职场':1, '设计·创意':1, '野生技能协会':1,
    '软件应用':1, '计算机技术':1, '科工机械':1, '极客DIY':1,
    '应试教育':1, '大学专业知识':1, '非应试语言学习':1, '社会观察':1, '时政解读':1,
    '设计艺术':1, '心理杂谈':1, '职场发展':1, '其他知识杂谈':1, '人工智能':1
  };
  var STUDY_TYPEIDS = {
    '36':1, '201':1, '124':1, '228':1, '207':1, '208':1, '209':1, '229':1, '122':1,
    '230':1, '231':1, '232':1, '233':1
  };
  /* 当前“分区”选项的大类归属，避免 B 站返回跑偏后前后台显示不一致 */
  var RANGE_TYPEIDS = {
    '208': {'208':1},
    '36': {'36':1, '201':1, '124':1, '228':1, '207':1, '208':1, '209':1, '229':1, '122':1},
    '188': {'230':1, '231':1, '232':1, '233':1},
    '209': {'209':1}
  };
  var RANGE_TYPES = {
    '208': {'校园学习':1, '大学专业知识':1},
    '36': {'知识':1, '应试教育':1, '大学专业知识':1, '非应试语言学习':1, '商业财经':1, '社会观察':1,
           '时政解读':1, '人文历史':1, '设计艺术':1, '心理杂谈':1, '职场发展':1, '科学科普':1,
           '其他知识杂谈':1, '校园学习':1, '职业职场':1, '设计·创意':1, '野生技能协会':1, '科学科普':1,
           '社科·法律·心理':1, '财经商业':1, '人文历史':1},
    '188': {'软件应用':1, '计算机技术':1, '科工机械':1, '极客DIY':1, '人工智能':1},
    '209': {'职业职场':1, '职场发展':1}
  };
  function studyOK(v){
    var id = String(v.typeid || '');
    var tn = String(v.tname || '').trim();
    if(!(id && STUDY_TYPEIDS[id]) && !(tn && STUDY_TYPES[tn])) return false;
    var hay = String(v.title || '') + ' ' + String(v.tag || '');
    if(BAN_RE.test(hay) || FLUFF_RE.test(hay)) return false;
    return true;
  }
  function rangeOK(v, range){
    var ids = RANGE_TYPEIDS[range];
    if(!ids) return true;
    var id = String(v.typeid || '');
    if(id && ids[id]) return true;
    var names = RANGE_TYPES[range] || {};
    return !!names[String(v.tname || '').trim()];
  }
  function normResult(r){
    return {
      bvid: r.bvid || '', aid: r.aid || 0, title: cleanText(r.title || ''), author: r.author || '',
      mid: r.mid || 0, pic: normPic(r.pic), face: normPic(r.upic || r.uface || ''), play: Number(r.play) || 0,
      pubdate: Number(r.pubdate) || 0, duration: r.duration || '', tname: r.typename || '', typeid: String(r.typeid || ''),
      tag: cleanText(r.tag || ''), desc: cleanText(r.description || ''), union: !!r.is_union_video,
      q: ST.q || ''
    };
  }
  function normUser(r){
    return {
      mid: r.mid == null ? '' : String(r.mid),
      uname: cleanText(r.uname || ''),
      sign: cleanText(r.usign || ''),
      fans: Number(r.fans) || 0,
      videos: (r.videos == null ? null : (Number(r.videos) || 0)),
      pic: normPic(r.upic || ''),
      verify: cleanText(((r.official_verify || {}).desc) || '')
    };
  }
  function copyVideo(v){
    return {
      bvid: v.bvid, aid: v.aid || 0, title: v.title || '', author: v.author || '', mid: v.mid || 0,
      pic: v.pic || '', face: v.face || '', play: Number(v.play) || 0, pubdate: Number(v.pubdate) || 0,
      duration: v.duration || '', tname: v.tname || '', typeid: v.typeid || '', tag: v.tag || '', desc: v.desc || '',
      union: !!v.union, cat: v.cat || '', q: v.q || '', addedAt: Date.now()
    };
  }
  function effQ(){ return String(ST.q || '').trim(); }
  function bvOf(text){
    var m = String(text || '').match(/BV[0-9A-Za-z]{10}/i);
    return m ? ('BV' + m[0].slice(2)) : '';
  }
  function initialHTML(){
    var isUni = (typeof MODE !== 'undefined' && MODE === 'uni');
    var chips = isUni ? ['高数','线性代数','概率论','大学物理','英语'] : ['数学','物理','化学','英语','生物'];
    return '<div class="bili-empty">' +
      '<div class="et">搜一门课，先把整门课过一遍</div>' +
      '<div class="ep">只在学习分区里搜，并过滤娱乐内容。看课时只记几个字的关键词，看完用关键词回忆，再把关键词按章节和自己的结构整理成导图。</div>' +
      '<div class="bili-qchips">' + chips.map(function(q){
        return '<button class="bili-qchip" data-qs="' + ee(q) + '" type="button">' + ee(q) + '</button>';
      }).join('') + '</div>' +
      '<div class="bili-mcard"><div class="mt">关键词 → 回忆 → 导图</div>' +
      '<p class="mp">看课时只记几个字的关键词，不抄句子。看完只看关键词回忆；再把关键词按章节和自己的结构连成导图。导图里只放关键词，不放图片和详细解释。</p>' +
      '<button class="ml" data-method="1" type="button">看方法 →</button></div></div>';
  }
  function initialUserHTML(){
    return '<div class="bili-empty"><div class="et">按UP主找课</div>' +
      '<div class="ep">输入 UP主 的名字，先找到人；点进他的主页就能看他的视频。适合跟着一个老师系统学。</div></div>';
  }
  function initialTopicHTML(){
    return '<div class="bili-empty"><div class="et">按主题找UP主</div>' +
      '<div class="ep">输入一个主题，比如「高数」「Python」「考研英语」。会推荐这个主题下比较有名的 UP主，列出他们的相关视频；点 UP主 头像或「看TA的主页」可以进入他的空间看这个主题下的全部匹配视频，也可以多选几位只看他们的视频。</div></div>';
  }
  function rowHTML(v, i){
    var sel = isPicked(v.bvid);
    var img = v.pic ? '<img src="' + ee(v.pic) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">' : '';
    var meta = [];
    if(v.author){
      if(v.mid) meta.push('<button class="bili-authorlink" type="button" data-author="' + ee(String(v.mid)) + '" data-aname="' + ee(v.author) + '" data-aface="' + ee(v.face || '') + '">' + ee(v.author) + '</button>');
      else meta.push('<span>' + ee(v.author) + '</span>');
    }
    if(v.play) meta.push('<span>' + escNum(fmtCount(v.play)) + ' 播放</span>');
    if(v.pubdate) meta.push('<span>' + fmtDate(v.pubdate) + '</span>');
    if(v.union) meta.push('<span class="badge">合集</span>');
    return '<div class="bili-row' + (sel ? ' sel' : '') + '" data-i="' + i + '" data-bv="' + ee(v.bvid) + '">' +
      '<div class="bili-thumb" data-play="1"><div class="ph" aria-hidden="true">无封面</div>' + img +
      (v.duration ? '<span class="dur">' + ee(v.duration) + '</span>' : '') +
      '<span class="play">▶</span></div>' +
      '<div class="bili-info"><div class="bili-ititle">' + ee(v.title) + '</div>' +
      '<div class="bili-imeta">' + meta.join('') + '</div></div>' +
      '<div class="bili-check">✓</div></div>';
  }
  function escNum(s){ return ee(s); }
  function userRowHTML(u, i){
    var img = u.pic ? '<img src="' + ee(u.pic) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">' : '';
    var meta = [];
    if(u.fans) meta.push(fmtCount(u.fans) + ' 粉丝');
    if(u.videos != null) meta.push(u.videos + ' 个视频');
    var fl = u.mid ? '<button class="bili-followbtn bili-userfollow' + (isFollowed(u.mid) ? ' on' : '') + '" type="button" data-follow="' + ee(String(u.mid)) + '" aria-pressed="' + (isFollowed(u.mid) ? 'true' : 'false') + '">' + (isFollowed(u.mid) ? '已关注' : '＋ 关注') + '</button>' : '';
    return '<div class="bili-userrow" data-uidx="' + i + '">' +
      '<span class="bili-uavatar">UP' + img + '</span>' +
      '<span class="bili-uinfo"><span class="bili-uname">' + ee(u.uname) + '</span>' +
      (u.sign ? '<span class="bili-usign">' + ee(u.sign) + '</span>' : '') +
      '<span class="bili-umeta">' + meta.join(' · ') + '</span></span>' +
      fl + '<span class="bili-uarrow">›</span></div>';
  }
  /* ---------------- 按主题推荐 UP主 ---------------- */
  function topicKeyOfVideo(v){
    if(v && v.mid) return String(v.mid);
    return 'n:' + String((v && v.author) || '').trim();
  }
  function topicSelectedKeys(){
    var out = [], p = ST.topic.picked;
    for(var k in p) if(Object.prototype.hasOwnProperty.call(p, k) && p[k]) out.push(k);
    return out;
  }
  function updateTopicBar(){
    var bar = Q('#biliTopicBar'); if(!bar) return;
    var n = topicSelectedKeys().length;
    if(n){
      bar.innerHTML = '<span>已选 <b>' + n + '</b> 位 UP主</span>' +
        '<button class="bili-topicgo" type="button" data-topic-focus="1">只看这些UP主</button>' +
        '<button class="bili-topicclear" type="button" data-topic-clear="1">清空</button>';
    }else{
      bar.innerHTML = '<span>点 UP主 右边的「选择」可多选，只看他们的视频</span>';
    }
    var box = Q('#biliResults');
    if(box){
      var btns = box.querySelectorAll('[data-topic-select]');
      for(var i = 0; i < btns.length; i++){
        var k = btns[i].dataset.topicSelect;
        var on = !!(ST.topic.picked[k]);
        btns[i].classList.toggle('on', on);
        btns[i].textContent = on ? '已选' : '选择';
        btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }
  }
  function toggleTopicPick(key){
    if(!key) return;
    if(ST.topic.picked[key]) delete ST.topic.picked[key];
    else ST.topic.picked[key] = true;
    updateTopicBar();
  }
  function topicCardHTML(r){
    var key = r.key || r.mid || ('n:' + r.uname);
    var on = !!ST.topic.picked[key];
    var expanded = !!(ST.topic.expanded && ST.topic.expanded[key]);
    var meta = [];
    if(r.fans != null) meta.push(fmtCount(r.fans) + ' 粉丝');
    if(r.totalPlay) meta.push('相关视频合计 ' + fmtCount(r.totalPlay) + ' 播放');
    var face = r.face || '';
    var aimg = face ? '<img src="' + ee(face) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">' : '';
    var show = expanded ? r.videos : r.videos.slice(0, 5);
    var vids = '';
    for(var i = 0; i < show.length; i++){
      var v = show[i], picked = isPicked(v.bvid);
      var vimg = v.pic ? '<img src="' + ee(v.pic) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">' : '';
      var vm = [];
      if(v.play) vm.push(fmtCount(v.play) + ' 播放');
      if(v.pubdate) vm.push(fmtDate(v.pubdate));
      vids += '<div class="bili-topicvid">' +
        '<button class="bili-thumb bili-topicthumb" type="button" data-topic-play="' + ee(v.bvid) + '" title="播放">' +
        '<div class="ph" aria-hidden="true">无封面</div>' + vimg +
        (v.duration ? '<span class="dur">' + ee(v.duration) + '</span>' : '') +
        '<span class="play">▶</span></button>' +
        '<div class="bili-topicinfo">' +
        '<button class="bili-topictitle" type="button" data-topic-play="' + ee(v.bvid) + '">' + ee(v.title) + '</button>' +
        (vm.length ? '<div class="bili-topicvmeta">' + ee(vm.join(' · ')) + '</div>' : '') +
        '</div>' +
        '<button class="bili-topicadd' + (picked ? ' on' : '') + '" type="button" data-topic-add="' + ee(v.bvid) + '" title="放入待看">' + (picked ? '✓' : '＋') + '</button></div>';
    }
    if(r.videos.length > 5){
      vids += '<button class="bili-topicexpand" type="button" data-topic-expand="' + ee(key) + '">' +
        (expanded ? '收起' : ('展开全部 ' + r.videos.length + ' 个 ›')) + '</button>';
    }
    var fbtn = r.mid ? '<button class="bili-followbtn bili-topicfollow' + (isFollowed(r.mid) ? ' on' : '') + '" type="button" data-follow="' + ee(String(r.mid)) + '" aria-pressed="' + (isFollowed(r.mid) ? 'true' : 'false') + '">' + (isFollowed(r.mid) ? '已关注' : '＋ 关注') + '</button>' : '';
    return '<div class="bili-topiccard">' +
      '<div class="bili-topichd">' +
      '<button class="bili-topicwho" type="button" data-topic-open="' + ee(key) + '">' +
      '<span class="bili-uavatar">UP' + aimg + '</span>' +
      '<span class="bili-uinfo"><span class="bili-uname">' + ee(r.uname) + '</span>' +
      '<span class="bili-umeta">' + (meta.length ? meta.join(' · ') : '正在获取粉丝数') + '</span></span>' +
      '</button>' +
      '<button class="bili-topicpick' + (on ? ' on' : '') + '" type="button" data-topic-select="' + ee(key) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + (on ? '已选' : '选择') + '</button>' +
      '</div>' +
      '<div class="bili-topicrow"><span class="bili-topiccount">这里找到 ' + r.videos.length + ' 个相关视频' +
      (r.videos.length > 5 && !expanded ? ' · 先看前 5 个' : '') + '</span>' +
      '<span class="bili-topicactions">' + fbtn +
      '<button class="bili-topicopen" type="button" data-topic-open="' + ee(key) + '">看TA的主页 ›</button></span></div>' +
      '<div class="bili-topicvids">' + vids + '</div>' +
      '</div>';
  }
  function topicFindVideo(bv){
    var arr = ST.topic.videos;
    for(var i = 0; i < arr.length; i++) if(arr[i].bvid === bv) return arr[i];
    return null;
  }
  function topicFindRec(key){
    var arr = ST.topic.recs;
    for(var i = 0; i < arr.length; i++){
      var k = arr[i].key || arr[i].mid || ('n:' + arr[i].uname);
      if(String(k) === String(key)) return arr[i];
    }
    return null;
  }
  function renderTopicFocus(){
    var box = Q('#biliResults'), more = Q('#biliMore'), foot = Q('#biliFootnote');
    var recs = [], names = [];
    var arr = ST.topic.recs;
    for(var i = 0; i < arr.length; i++){
      var k = arr[i].key || arr[i].mid || ('n:' + arr[i].uname);
      if(ST.topic.picked[k]){ recs.push(arr[i]); names.push(arr[i].uname); }
    }
    var list = ST.topic.videos.filter(function(v){ return !!ST.topic.picked[topicKeyOfVideo(v)]; });
    ST.results = list; ST.resultsKind = 'video';
    var shortNames = names.slice(0, 4).join('、') + (names.length > 4 ? ' 等' : '');
    var head = '<div class="bili-authorbar"><span>只看所选 UP主：' + ee(shortNames) + '</span>' +
      '<button type="button" data-topic-back="1">返回UP主推荐</button></div>';
    if(!list.length){
      box.innerHTML = '<div class="bili-meta">只看所选 UP主</div>' + head +
        '<div class="bili-empty"><div class="et">这几位 UP主 在当前主题下没有更多相关视频</div>' +
        '<div class="ep">可以返回换几位，或点某位 UP主 的「只看这位UP主」查看他更多的学习视频。</div></div>';
      more.hidden = true; foot.textContent = '';
      return;
    }
    box.innerHTML = '<div class="bili-meta">只看所选 UP主 · ' + list.length + ' 个相关视频</div>' + head +
      list.map(function(v, i){ return rowHTML(v, i); }).join('');
    more.hidden = true;
    foot.textContent = '只显示你选中的 UP主 · 点封面播放，点条目加入待看';
  }
  function renderTopicResults(){
    var box = Q('#biliResults'); if(!box) return;
    var more = Q('#biliMore'), foot = Q('#biliFootnote');
    if(ST.loading && !ST.topic.recs.length){
      box.innerHTML = '<div class="bili-loading"><i></i>正在找有名的UP主…</div>';
      more.hidden = true; foot.textContent = '';
      return;
    }
    if(ST.errorMsg && !ST.topic.recs.length){
      box.innerHTML = '<div class="bili-error">' + ee(ST.errorMsg) +
        '<br><button data-retry="1" type="button">重试</button></div>';
      more.hidden = true; foot.textContent = '';
      return;
    }
    if(!ST.q){
      box.innerHTML = initialTopicHTML();
      more.hidden = true; foot.textContent = '';
      return;
    }
    if(!ST.topic.recs.length){
      box.innerHTML = '<div class="bili-empty"><div class="et">没找到</div><div class="ep">' +
        (ST.filtered ? ('这个主题下搜到的 ' + ST.filtered + ' 条都不属于学习分区。换个主题或换种说法试试。') : '换个主题试试。') +
        '</div></div>';
      more.hidden = true; foot.textContent = '';
      return;
    }
    if(ST.topic.focus){ renderTopicFocus(); return; }
    ST.results = ST.topic.recs; ST.resultsKind = 'topic';
    box.innerHTML = '<div class="bili-meta">按主题「' + ee(ST.q) + '」推荐 UP主 · 已显示 ' + ST.topic.recs.length + ' 位</div>' +
      '<div class="bili-topicbar" id="biliTopicBar"></div>' +
      ST.topic.recs.map(topicCardHTML).join('');
    more.hidden = true;
    foot.textContent = '来自 B站搜索 · 仅保留学习分区 · 点头像看TA主页，点「选择」可多选只看他们的视频';
    updateTopicBar();
  }
  function renderResults(){
    var box = Q('#biliResults'); if(!box) return;
    if(ST.searchMode === 'topic' && !ST.author){ renderTopicResults(); return; }
    if(ST.searchMode === 'user' && ST.author){ renderAuthorViewSafe(); return; }
    var more = Q('#biliMore'), foot = Q('#biliFootnote');
    var isUserMode = ST.searchMode === 'user';
    var isAuthorView = isUserMode && ST.author && ST.resultsKind === 'video';
    if(ST.loading && !ST.results.length){
      box.innerHTML = '<div class="bili-loading"><i></i>' + (isUserMode ? '正在找…' : '正在搜…') + '</div>';
      more.hidden = true; foot.textContent = '';
      return;
    }
    if(ST.errorMsg && !ST.results.length){
      box.innerHTML = '<div class="bili-error">' + ee(ST.errorMsg) +
        '<br><button data-retry="1" type="button">重试</button></div>';
      more.hidden = true; foot.textContent = '';
      return;
    }
    if(!ST.results.length){
      if(!ST.q){
        box.innerHTML = isUserMode ? initialUserHTML() : initialHTML();
        more.hidden = true; foot.textContent = '';
        return;
      }
      var miss;
      if(isUserMode){
        miss = isAuthorView ? '这位 UP主这一页没有可显示的学习视频。' : '没有找到这位 UP主，换个名字试试。';
      }else{
        miss = ST.filtered
          ? ('这一页 ' + ST.filtered + ' 条不属于学习分区，已过滤。换个关键词或分区再试。')
          : '换个关键词试试。';
      }
      box.innerHTML = '<div class="bili-empty"><div class="et">没搜到</div><div class="ep">' + miss + '</div></div>';
      more.hidden = !ST.hasMore; more.disabled = false; more.textContent = '加载更多';
      foot.textContent = ST.hasMore ? '可以继续加载更多页' : '';
      return;
    }
    var meta;
    if(isAuthorView){
      meta = 'UP主：' + ee(ST.author.uname) + ' · 已显示 ' + ST.results.length + ' 个视频';
      if(ST.filtered) meta += ' · 已过滤 ' + ST.filtered + ' 条';
    }else if(isUserMode){
      meta = '按UP主搜索「' + ee(ST.q) + '」 · 已显示 ' + ST.results.length + ' 位';
    }else{
      meta = '已按「' + ee(effQ()) + '」搜索 · 已显示 ' + ST.results.length + ' 条';
      if(ST.filtered) meta += ' · 已过滤 ' + ST.filtered + ' 条';    }
    if(ST.errorMsg) meta += ' · ' + ee(ST.errorMsg);
    var head = '';
    if(isAuthorView){
      var backLabel = (ST.authorFrom && ST.authorFrom.mode === 'topic') ? '返回UP主推荐' :
        ((ST.authorFrom && ST.authorFrom.mode === 'video') ? '返回搜索' : '返回UP主搜索');
      head = '<div class="bili-authorbar"><span>只看 UP主：' + ee(ST.author.uname) + '</span>' +
        '<button type="button" data-uaback="1">' + backLabel + '</button></div>';
    }
    var body;
    if(ST.resultsKind === 'user') body = ST.results.map(function(u, i){ return userRowHTML(u, i); }).join('');
    else body = ST.results.map(function(v, i){ return rowHTML(v, i); }).join('');
    box.innerHTML = '<div class="bili-meta">' + meta + '</div>' + head + body;
    more.hidden = !ST.hasMore; more.disabled = ST.loading;
    more.textContent = ST.loading ? '正在搜…' : '加载更多';
    foot.textContent = isUserMode
      ? (isAuthorView ? '只显示这位 UP主 · 点封面播放，点条目加入待看' : '按UP主搜索 · 点 UP主 看他的视频')
      : '来自 B站搜索 · 只在学习分区查找 · 点封面播放，点条目加入待看';
  }
  function syncRowSelection(){
    var rows = Q('#biliResults') ? Q('#biliResults').querySelectorAll('.bili-row') : [];
    for(var i=0;i<rows.length;i++){
      var idx = Number(rows[i].dataset.i);
      var v = ST.results[idx];
      if(v) rows[i].classList.toggle('sel', isPicked(v.bvid));
    }
  }
  function fetchSearch(page, reset){
    if(reset){
      ST.results = []; ST.seen = {}; ST.filtered = 0; ST.page = 1; ST.hasMore = true; ST.errorMsg = '';
    }
    var seq = ++ST.searchSeq;
    ST.loading = true; ST.errorMsg = ''; ST.resultsKind = 'video';
    renderResults();
    var f = ST.filters;
    var params = { search_type:'video', keyword: effQ(), page: page, page_size: 20,
      order: f.order, duration: f.dur, tids: f.range };
    if(f.time && f.time !== '0'){
      var now = Math.floor(Date.now() / 1000);
      params.pubtime_begin_s = now - Number(f.time) * 86400;
      params.pubtime_end_s = now;
    }
    biliSearch(params).then(function(j){
      if(seq !== ST.searchSeq) return;
      var d = j.data || {}, arr = d.result || [];
      var kept = [], filt = 0;
      for(var i=0;i<arr.length;i++){
        var r = arr[i]; if(!r || !r.bvid) continue;
        if(ST.seen[r.bvid]) continue;
        var v = normResult(r);
        if(!studyOK(v) || !rangeOK(v, f.range)){ filt++; continue; }
        ST.seen[v.bvid] = 1; kept.push(v);
      }
      ST.filtered += filt;
      ST.results = ST.results.concat(kept);
      ST.page = page;
      ST.hasMore = (arr.length >= 20) && page < 50;
      ST.loading = false;
      renderResults();
    }).catch(function(e){
      if(seq !== ST.searchSeq) return;
      ST.loading = false;
      var msg = (e && e.message) || String(e);
      if(ST.results.length){ tip('加载失败：' + msg); ST.errorMsg = ''; renderResults(); }
      else { ST.errorMsg = msg; renderResults(); }
    });
  }
  /* ---------------- 按主题：搜视频 → 按UP主聚合 → 粉丝数排序 ---------------- */
  var FANS = loadJ(KEYS.fans, null);
  if(!FANS || typeof FANS !== 'object' || Array.isArray(FANS)) FANS = {};
  function fetchFans(mid){
    if(!mid) return Promise.resolve(null);
    var k = String(mid), c = FANS[k];
    if(c && c.at && (Date.now() - c.at) < 7 * 86400000) return Promise.resolve(Number(c.v) || 0);
    return biliGet('https://api.bilibili.com/x/relation/stat?vmid=' + encodeURIComponent(k), 12000)
      .then(function(t){
        var j = JSON.parse(t);
        if(j.code !== 0) throw new Error(apiErr(j));
        var v = Number((j.data || {}).follower) || 0;
        FANS[k] = { v:v, at:Date.now() }; saveJ(KEYS.fans, FANS);
        return v;
      }).catch(function(){ return null; });
  }
  function fetchFansLimited(recs){
    var todo = recs.slice(0), i = 0;
    function worker(){
      if(i >= todo.length) return Promise.resolve();
      var r = todo[i++];
      return fetchFans(r.mid).then(function(f){ r.fans = f; return null; }).then(worker);
    }
    var jobs = [];
    for(var n = 0; n < 3; n++) jobs.push(worker());
    return Promise.all(jobs);
  }
  function topicPage(pg){
    return biliSearch({ search_type:'video', keyword:ST.q, page:pg, page_size:20,
      order:'totalrank', duration:'0' }).then(function(j){
      var d = j.data || {}, arr = d.result || [], out = [], filt = 0;
      for(var i = 0; i < arr.length; i++){
        var r = arr[i]; if(!r || !r.bvid) continue;
        var v = normResult(r);
        if(!studyOK(v)){ filt++; continue; }
        out.push(v);
      }
      return { vids:out, raw:arr.length, filt:filt };
    });
  }
  function buildTopicFromVideos(all, filt, pages, rawTotal, seq){
    var map = {}, recs = [];
    for(var i = 0; i < all.length; i++){
      var v = all[i], key = topicKeyOfVideo(v), r = map[key];
      if(!r){
        r = { key:key, mid:(v.mid ? String(v.mid) : ''), uname:v.author || '', face:v.face || '', fans:null, videos:[], totalPlay:0 };
        map[key] = r; recs.push(r);
      }
      if(v.mid && !r.mid) r.mid = String(v.mid);
      if(v.face && !r.face) r.face = v.face;
      r.totalPlay += Number(v.play) || 0;
      r.videos.push(v);
    }
    recs.forEach(function(r){
      r.videos.sort(function(a,b){ return (Number(b.play) || 0) - (Number(a.play) || 0); });
    });
    recs.sort(function(a,b){
      return (b.totalPlay - a.totalPlay) || (b.videos.length - a.videos.length);
    });
    var cand = recs.slice(0, 12);
    return fetchFansLimited(cand).then(function(){
      if(seq != null && seq !== ST.searchSeq) return;
      cand.sort(function(a,b){
        var fa = (a.fans == null ? -1 : Number(a.fans));
        var fb = (b.fans == null ? -1 : Number(b.fans));
        if(fa !== fb) return fb - fa;
        return (b.totalPlay - a.totalPlay) || (b.videos.length - a.videos.length);
      });
      ST.topic.recs = cand.slice(0, 8);
      ST.topic.videos = all;
      ST.topic.picked = {};
      ST.topic.expanded = {};
      ST.topic.focus = false;
      ST.topic.pages = pages;
      ST.topic.fetched = rawTotal;
      ST.results = ST.topic.recs;
      ST.resultsKind = 'topic';
      ST.filtered = filt;
      ST.hasMore = false;
      ST.loading = false;
      renderResults();
    });
  }
  function fetchTopicSearch(page, reset){
    var q = String(ST.q || '').trim();
    if(!q) return;
    if(reset){
      ST.topic.recs = []; ST.topic.videos = []; ST.topic.picked = {}; ST.topic.expanded = {}; ST.topic.focus = false;
      ST.topic.pages = 0; ST.topic.fetched = 0;
      ST.results = []; ST.seen = {}; ST.filtered = 0; ST.errorMsg = ''; ST.hasMore = false;
    }
    var seq = ++ST.searchSeq;
    ST.loading = true; ST.errorMsg = ''; ST.author = null;
    renderResults();
    var all = [], filt = 0, pages = 0, rawTotal = 0, seenBv = {};
    function next(pg){
      return topicPage(pg).then(function(res){
        if(seq !== ST.searchSeq) return null;
        for(var i = 0; i < res.vids.length; i++){
          var v = res.vids[i];
          if(seenBv[v.bvid]) continue;
          seenBv[v.bvid] = 1; all.push(v);
        }
        filt += res.filt;
        rawTotal += res.raw;
        pages++;
        if(pg === 1 && res.raw >= 20) return next(2);
        return null;
      });
    }
    next(1).then(function(){
      if(seq !== ST.searchSeq) return null;
      if(!all.length){
        ST.loading = false; ST.topic.recs = []; ST.topic.videos = []; ST.filtered = filt;
        ST.results = []; ST.resultsKind = 'topic'; ST.hasMore = false;
        renderResults();
        return null;
      }
      return buildTopicFromVideos(all, filt, pages, rawTotal, seq);
    }).catch(function(e){
      if(seq !== ST.searchSeq) return;
      if(all.length){
        buildTopicFromVideos(all, filt, pages, rawTotal, seq).catch(function(){
          if(seq !== ST.searchSeq) return;
          ST.loading = false; ST.errorMsg = (e && e.message) || String(e); renderResults();
        });
      }else{
        ST.loading = false; ST.errorMsg = (e && e.message) || String(e); ST.resultsKind = 'topic';
        renderResults();
      }
    });
  }
  function userRank(u, ql){
    var n = String(u.uname || '').toLowerCase();
    if(n === ql) return 2;
    if(n.indexOf(ql) === 0) return 1;
    return 0;
  }
  function fetchUserSearch(page, reset){
    var q = String(ST.q || '').trim();
    if(!q) return;
    if(reset){
      ST.results = []; ST.seen = {}; ST.filtered = 0; ST.page = 1; ST.hasMore = true; ST.errorMsg = '';
    }
    var seq = ++ST.searchSeq;
    ST.loading = true; ST.errorMsg = ''; ST.author = null; ST.resultsKind = 'user';
    renderResults();
    var params = { search_type:'bili_user', keyword:q, page:page, page_size:20 };
    biliSearch(params).then(function(j){
      if(seq !== ST.searchSeq) return;
      var d = j.data || {}, arr = d.result || [];
      var kept = [], filt = 0;
      for(var i=0;i<arr.length;i++){
        var r = arr[i]; if(!r || !r.mid) continue;
        if(ST.seen['u' + r.mid]) continue;
        var u = normUser(r);
        if(!u.uname) continue;
        if(u.videos === 0) continue;
        ST.seen['u' + u.mid] = 1; kept.push(u);
      }
      ST.filtered += filt;
      ST.results = ST.results.concat(kept);
      var ql = q.toLowerCase();
      ST.results.sort(function(a,b){
        var ar = userRank(a, ql), br = userRank(b, ql);
        if(ar !== br) return br - ar;
        return b.fans - a.fans;
      });
      ST.page = page;
      ST.hasMore = (arr.length >= 20) && page < 50;
      ST.loading = false;
      renderResults();
    }).catch(function(e){
      if(seq !== ST.searchSeq) return;
      ST.loading = false;
      var msg = (e && e.message) || String(e);
      if(ST.results.length){ tip('加载失败：' + msg); ST.errorMsg = ''; renderResults(); }
      else { ST.errorMsg = msg; renderResults(); }
    });
  }
  function authorViewFresh(keyword){
    var kw = String(keyword || '').trim();
    return { keyword:kw, draft:kw, filter:{type:'all', id:'', name:''}, page:0, total:0, size:0, loaded:0, base:[], token:0, autoTimer:null,
      collections:[], colPage:0, colTotal:0, colSize:0, colHasMore:false, colsLoaded:false, colsBusy:false, colsError:'', colSeq:0, colsModalOpen:false };
  }
  function authorMatchKeyword(v, kw){
    var toks = String(kw || '').toLowerCase().split(/\s+/).filter(Boolean);
    if(!toks.length) return true;
    var hay = [v.title, v.desc, v.tag, v.tname].join(' ').toLowerCase();
    for(var i = 0; i < toks.length; i++) if(hay.indexOf(toks[i]) < 0) return false;
    return true;
  }
  function authorFilteredVideos(base, kw){
    if(!kw) return base.slice();
    return base.filter(function(v){ return authorMatchKeyword(v, kw); });
  }
  function resetAuthorView(keyword){
    if(ST.authorView && ST.authorView.autoTimer){ clearTimeout(ST.authorView.autoTimer); }
    ST.authorView = authorViewFresh(keyword);
  }
  /* ---------------- UP主投稿 / 二次搜索 / 合集系列 ----------------
     B 站这些接口不需要 WBI：
       /x/series/recArchivesByKeywords  mid + keywords(空=全部) + ps=0(一次取全部)
       /x/polymer/web-space/seasons_series_list  mid + page_num + page_size
       /x/polymer/web-space/seasons_archives_list  mid + season_id
       /x/series/archives  mid + series_id
     按 UP主查看时展示的是他的全部投稿（不再做学习分区过滤）；二次搜索在已取回的全部投稿里本地筛。 */
  var AUTHOR_PS = 0;        /* ps=0: 一次返回该 UP 主全部投稿 */
  var AUTHOR_SEASON_PS = 100;
  var AUTHOR_SERIES_PS = 0;  /* 系列接口 ps=0 也表示全部 */
  var AUTHOR_COL_PS = 20;
  var AUTHOR_GAP = 650;
  var AUTHOR_Q = [], AUTHOR_RUN = false, AUTHOR_LAST = 0;
  var AUTHOR_RETRY_WAITS = [900, 2200, 4500];
  var AUTHOR_MAX_PAGES = 300;
  var AUTHOR_AUTO_MAX = 30;

  function authorDelay(ms){ return new Promise(function(r){ setTimeout(r, ms); }); }
  function authorStaleErr(){ var e = new Error('stale'); e.stale = true; return e; }
  function authorQueue(fn, stale){
    return new Promise(function(resolve, reject){
      AUTHOR_Q.push({ fn:fn, resolve:resolve, reject:reject, stale:stale });
      authorDrain();
    });
  }
  function authorDrain(){
    if(AUTHOR_RUN || !AUTHOR_Q.length) return;
    var job = AUTHOR_Q.shift();
    if(job.stale && job.stale()){ job.reject(authorStaleErr()); authorDrain(); return; }
    AUTHOR_RUN = true;
    var wait = Math.max(0, AUTHOR_GAP - (Date.now() - AUTHOR_LAST));
    setTimeout(function(){
      if(job.stale && job.stale()){ AUTHOR_RUN = false; job.reject(authorStaleErr()); authorDrain(); return; }
      AUTHOR_LAST = Date.now();
      Promise.resolve().then(job.fn).then(function(v){ AUTHOR_RUN = false; if(job.resolve) job.resolve(v); authorDrain(); },
        function(e){ AUTHOR_RUN = false; if(job.reject) job.reject(e); authorDrain(); });
    }, wait);
  }
  function biliJsonData(url, timeout){
    return biliGet(url, timeout || 25000).then(function(t){
      var j; try{ j = JSON.parse(t); }catch(e){ throw new Error('B站返回格式不对'); }
      if(j.code !== 0){ var e = new Error(apiErr(j)); e.code = j.code; throw e; }
      return j.data || {};
    });
  }
  function authorRetryable(e){
    var c = Number(e && e.code);
    if(c === -400 || c === -404 || c === -101) return false;
    return true;
  }
  function authorGetData(url, stale){
    return authorQueue(function(){
      var attempt = 0;
      function go(){
        if(stale && stale()) return Promise.reject(authorStaleErr());
        return biliJsonData(url).catch(function(e){
          if(attempt >= AUTHOR_RETRY_WAITS.length || !authorRetryable(e)) throw e;
          var w = AUTHOR_RETRY_WAITS[attempt++] || 4500;
          return authorDelay(w).then(go);
        });
      }
      return go();
    }, stale);
  }
  function authorPageInfo(d, fallbackPage, fallbackSize){
    var p = (d && d.page) || {};
    var total = p.count != null ? p.count : (p.total != null ? p.total : (p.total_count != null ? p.total_count : 0));
    var size = p.size != null ? p.size : (p.ps != null ? p.ps : (p.page_size != null ? p.page_size : 0));
    var page = p.num != null ? p.num : (p.pn != null ? p.pn : (p.page_num != null ? p.page_num : fallbackPage));
    return { total:Number(total)||0, size:Number(size)||Number(fallbackSize)||0, page:Number(page)||fallbackPage };
  }
  function normAuthorVideo(r){
    if(!r) return null;
    var a = ST.author || {};
    var st = r.stat || {};
    var play = Number(st.view != null ? st.view : (r.play != null ? r.play : (r.view != null ? r.view : 0))) || 0;
    var dur = r.duration;
    if(typeof dur === 'number') dur = dur > 0 ? fmtSec(dur) : '';
    else dur = cleanText(dur || '');
    return {
      bvid: r.bvid || '', aid: Number(r.aid) || 0, title: cleanText(r.title || ''),
      author: cleanText(r.author || a.uname || ''), mid: (r.mid != null ? r.mid : (a.mid || 0)),
      pic: normPic(r.pic || r.cover || ''), face: normPic(r.upic || r.uface || a.face || ''), play: play,
      pubdate: Number(r.pubdate || r.ctime || r.created || 0) || 0,
      duration: dur, tname: cleanText(r.tname || r.typename || ''),
      typeid: String(r.typeid || ''), tag: cleanText(r.tag || ''),
      desc: cleanText(r.desc || r.description || ''),
      union: !!(r.is_union_video || r.is_union), q: ST.q || ''
    };
  }
  function normAuthorCollection(item, kind){
    if(!item) return null;
    var m = item.meta || item;
    var id = kind === 'season'
      ? (m.season_id != null ? m.season_id : (item.season_id != null ? item.season_id : (m.id != null ? m.id : item.id)))
      : (m.series_id != null ? m.series_id : (item.series_id != null ? item.series_id : (m.id != null ? m.id : item.id)));
    var name = cleanText(m.name || item.name || '');
    if(id == null || !name) return null;
    var st = item.stat || m.stat || {};
    var total = m.total != null ? m.total : (m.ep_num != null ? m.ep_num : (item.total != null ? item.total : ((item.archives && item.archives.length) || 0)));
    var view = m.view != null ? m.view : (m.web_visit != null ? m.web_visit : (st.view != null ? st.view : 0));
    var fav = m.favorite != null ? m.favorite : (m.fav != null ? m.fav : (m.favorite_count != null ? m.favorite_count : (st.favorite != null ? st.favorite : 0)));
    return { kind:kind, id:String(id), name:name, cover:normPic(m.cover || item.cover || ''), total:Number(total)||0,
      view:Number(view)||0, fav:Number(fav)||0 };
  }
  function authorUploadsUrl(pg, kw){
    var a = ST.author || {};
    return 'https://api.bilibili.com/x/series/recArchivesByKeywords?' + queryString({
      mid: a.mid || 0, keywords: kw || '', ps: AUTHOR_PS, pn: pg, orderby: 'pubdate'
    });
  }
  function authorSeasonUrl(pg, id){
    var a = ST.author || {};
    return 'https://api.bilibili.com/x/polymer/web-space/seasons_archives_list?' + queryString({
      mid: a.mid || 0, season_id: id, sort_reverse: 'true', page_num: pg, page_size: AUTHOR_SEASON_PS
    });
  }
  function authorSeriesUrl(pg, id){
    var a = ST.author || {};
    return 'https://api.bilibili.com/x/series/archives?' + queryString({
      mid: a.mid || 0, series_id: id, ps: AUTHOR_SERIES_PS, pn: pg
    });
  }
  function authorCollectionsUrl(pg){
    var a = ST.author || {};
    return 'https://api.bilibili.com/x/polymer/web-space/seasons_series_list?' + queryString({
      mid: a.mid || 0, page_num: pg, page_size: AUTHOR_COL_PS, web_location: '333.999'
    });
  }
  function authorUploadsPage(pg, kw, stale){
    return authorGetData(authorUploadsUrl(pg, kw), stale).then(function(d){
      var arr = Array.isArray(d.archives) ? d.archives : [];
      return { videos: arr.map(normAuthorVideo).filter(Boolean), page: authorPageInfo(d, pg, AUTHOR_PS), raw: arr.length };
    });
  }
  function authorSeasonPage(pg, id, stale){
    return authorGetData(authorSeasonUrl(pg, id), stale).then(function(d){
      var arr = Array.isArray(d.archives) ? d.archives : [];
      return { videos: arr.map(normAuthorVideo).filter(Boolean), page: authorPageInfo(d, pg, AUTHOR_SEASON_PS), raw: arr.length };
    });
  }
  function authorSeriesPage(pg, id, stale){
    return authorGetData(authorSeriesUrl(pg, id), stale).then(function(d){
      var arr = Array.isArray(d.archives) ? d.archives : [];
      return { videos: arr.map(normAuthorVideo).filter(Boolean), page: authorPageInfo(d, pg, AUTHOR_SERIES_PS), raw: arr.length };
    });
  }
  function authorCollectionsPage(pg, stale){
    return authorGetData(authorCollectionsUrl(pg), stale).then(function(d){
      var lists = d.items_lists || d.items || {};
      var out = [];
      (lists.seasons_list || []).forEach(function(it){ var c = normAuthorCollection(it, 'season'); if(c) out.push(c); });
      (lists.series_list || []).forEach(function(it){ var c = normAuthorCollection(it, 'series'); if(c) out.push(c); });
      return { collections: out, page: authorPageInfo(d, pg, AUTHOR_COL_PS), raw: out.length };
    });
  }
  function fetchAuthorVideos(page, reset){
    var a = ST.author; if(!a || !a.uname) return;
    var av = ST.authorView;
    if(av.autoTimer){ clearTimeout(av.autoTimer); av.autoTimer = null; }
    if(!reset && (!av.token || av.token !== ST.searchSeq)) return;
    var token = av.token;
    if(reset){
      token = ++ST.searchSeq;
      av.token = token;
      av.page = 0; av.total = 0; av.size = 0; av.loaded = 0; av.base = [];
      ST.results = []; ST.seen = {}; ST.filtered = 0; ST.page = 0; ST.hasMore = true; ST.errorMsg = '';
    }
    ST.loading = true; ST.errorMsg = ''; ST.resultsKind = 'video'; ST.page = page;
    renderResults();
    var aMid = String(a.mid || '');
    var stale = function(){
      return !ST.author || !ST.authorView || ST.authorView.token !== token ||
        String(ST.author.mid || '') !== aMid;
    };
    var filter = av.filter || { type:'all' };
    var kw = av.keyword || '';
    var p;
    if(filter.type === 'season') p = authorSeasonPage(page, filter.id, stale);
    else if(filter.type === 'series') p = authorSeriesPage(page, filter.id, stale);
    else p = authorUploadsPage(page, '', stale);
    p.then(function(res){
      if(stale()) return;
      var before = av.base.length;
      for(var i = 0; i < res.videos.length; i++){
        var v = res.videos[i];
        if(!v || !v.bvid || ST.seen[v.bvid]) continue;
        ST.seen[v.bvid] = 1; av.base.push(v);
      }
      var gained = av.base.length - before;
      ST.results = authorFilteredVideos(av.base, av.keyword || '');
      ST.page = page;
      av.page = page;
      if(res.page.total) av.total = res.page.total;
      if(res.page.size) av.size = res.page.size;
      av.loaded = av.base.length;
      var total = res.page.total || 0;
      var more;
      if(total > 0) more = av.base.length < total;
      else if(res.page.size > 0) more = res.videos.length > 0 && res.videos.length >= res.page.size;
      else more = false;
      if(!res.raw || gained === 0) more = false;
      ST.hasMore = !!(more && page < AUTHOR_MAX_PAGES);
      var autoMore = ST.hasMore && page < AUTHOR_AUTO_MAX;
      ST.loading = autoMore;
      renderResults();
      if(autoMore){
        av.autoTimer = setTimeout(function(){
          av.autoTimer = null;
          if(stale()) return;
          if(!ST.authorView || ST.authorView.token !== token) return;
          fetchAuthorVideos(page + 1, false);
        }, 60);
      }
    }).catch(function(e){
      if(stale()) return;
      ST.loading = false;
      ST.errorMsg = (e && e.message) || String(e);
      renderResults();
    });
  }
  function fetchAuthorCollections(reset){
    var a = ST.author; if(!a || !a.mid){ return Promise.resolve(); }
    var av = ST.authorView;
    if(av.colsBusy) return Promise.resolve();
    if(reset){
      av.collections = []; av.colPage = 0; av.colTotal = 0; av.colSize = 0; av.colHasMore = false;
      av.colsLoaded = false; av.colsError = ''; av.colSeq++;
    }
    var token = av.colSeq;
    var aMid = String(a.mid);
    var stale = function(){
      return !ST.author || !ST.authorView || String(ST.author.mid) !== aMid || ST.authorView.colSeq !== token;
    };
    var page = reset ? 1 : ((Number(av.colPage) || 0) + 1);
    av.colsBusy = true; av.colsError = '';
    if(ST.searchMode === 'user' && ST.author && !ST.loading) renderResults();
    return authorCollectionsPage(page, stale).then(function(res){
      if(stale()) return;
      var seen = {}, merged = [];
      if(!reset) av.collections.forEach(function(c){ var k = c.kind + ':' + c.id; if(!seen[k]){ seen[k] = 1; merged.push(c); } });
      res.collections.forEach(function(c){ var k = c.kind + ':' + c.id; if(!seen[k]){ seen[k] = 1; merged.push(c); } });
      av.collections = merged;
      av.colPage = res.page.page;
      av.colTotal = res.page.total || av.colTotal;
      av.colSize = res.page.size || av.colSize;
      av.colsLoaded = true; av.colsBusy = false;
      var more;
      if(av.colTotal > 0) more = av.collections.length < av.colTotal;
      else more = res.raw > 0 && res.raw >= (res.page.size || AUTHOR_COL_PS);
      if(!res.raw) more = false;
      av.colHasMore = more;
      renderResults();
      if(av.colsModalOpen) renderAuthorCollectionsModal();
    }).catch(function(e){
      if(stale()) return;
      av.colsBusy = false;
      av.colsError = (e && e.message) || String(e);
      renderResults();
      if(av.colsModalOpen) renderAuthorCollectionsModal();
    });
  }
  function authorBackLabel(){
    var o = ST.authorFrom || {};
    if(o.mode === 'topic') return '返回UP主推荐';
    if(o.mode === 'video') return '返回搜索';
    if(o.mode === 'picked') return '返回待看';
    return '返回UP主搜索';
  }
  function authorSearchHTML(){
    var av = ST.authorView || {};
    var active = !!(av.keyword || (av.filter && av.filter.type !== 'all'));
    return '<div class="bili-authorsearch">' +
      '<input id="biliAuthorQ" type="search" autocomplete="off" spellcheck="false" placeholder="在这个UP主里搜，比如 数列" value="' + ee(av.draft || '') + '">' +
      '<button id="biliAuthorGo" type="button">搜</button>' +
      (active ? '<button id="biliAuthorClear" type="button">清空</button>' : '') +
      '</div>';
  }
  function authorChipsHTML(){
    var av = ST.authorView || {};
    var cols = av.collections || [];
    var f = av.filter || { type:'all', id:'', name:'' };
    var html = '<div class="bili-authorcats"><div class="bili-chipLine">';
    html += '<button class="bili-vchip' + (f.type === 'all' && !av.keyword ? ' on' : '') + '" type="button" data-acat="all">全部投稿</button>';
    cols.slice(0, 40).forEach(function(c){
      var on = f.type === c.kind && String(f.id) === String(c.id);
      var title = (c.kind === 'season' ? '合集' : '系列') + (c.total ? (' · ' + c.total + ' 个视频') : '');
      html += '<button class="bili-vchip' + (on ? ' on' : '') + '" type="button" data-acat="' + c.kind +
        '" data-acaid="' + ee(c.id) + '" data-acaname="' + ee(c.name) + '" title="' + ee(title) + '">' + ee(c.name) + '</button>';
    });
    html += '<button class="bili-vchip bili-authorcatmore" type="button" data-acats-more="1">合集和系列 ›</button>';
    html += '</div>';
    if(av.colsBusy && !cols.length) html += '<div class="bili-catsnote">正在读取合集和系列…</div>';
    else if(av.colsError && !cols.length) html += '<div class="bili-catsnote">合集读取失败，点「合集和系列」重试</div>';
    else if(cols.length) html += '<button class="bili-catsnote bili-catsmore" type="button" data-acats-more="1">合集和系列 · 已加载 ' + cols.length + (av.colTotal ? ' / ' + av.colTotal : '') + ' 个 · 查看全部 ›</button>';
    html += '</div>';
    return html;
  }
  function renderAuthorViewSafe(){
    var ae = document.activeElement;
    var focusInput = !!(ae && ae.id === 'biliAuthorQ');
    var ss = focusInput ? ae.selectionStart : 0, se = focusInput ? ae.selectionEnd : 0;
    var pane = Q('#biliPaneSearch');
    var top = pane ? pane.scrollTop : 0;
    renderAuthorView();
    if(focusInput){
      var ni = Q('#biliAuthorQ');
      if(ni){ ni.focus(); try{ ni.setSelectionRange(ss, se); }catch(e){} }
    }
    if(pane) pane.scrollTop = top;
  }
  function renderAuthorView(){
    var box = Q('#biliResults'); if(!box) return;
    var more = Q('#biliMore'), foot = Q('#biliFootnote');
    var av = ST.authorView || authorViewFresh();
    var a = ST.author; if(!a) return;
    var afl = isFollowed(a.mid);
    var afollow = a.mid ? '<button class="bili-followbtn' + (afl ? ' on' : '') + '" type="button" data-follow="' + ee(String(a.mid)) + '" aria-pressed="' + (afl ? 'true' : 'false') + '">' + (afl ? '已关注' : '＋ 关注') + '</button>' : '';
    var head = '<div class="bili-authorbar"><span>只看 UP主：' + ee(a.uname) + '</span>' +
      afollow + '<button type="button" data-uaback="1">' + authorBackLabel() + '</button></div>' +
      authorSearchHTML() + authorChipsHTML();
    if(ST.loading && !ST.results.length){
      box.innerHTML = head + '<div class="bili-loading"><i></i>正在读取这位 UP主 的视频…</div>';
      more.hidden = true; foot.textContent = '';
      return;
    }
    if(ST.errorMsg && !ST.results.length){
      box.innerHTML = head + '<div class="bili-error">' + ee(ST.errorMsg) +
        '<br><button data-retry="1" type="button">重试</button></div>';
      more.hidden = true; foot.textContent = 'B站接口偶尔会限流，会自动重试';
      return;
    }
    if(!ST.results.length){
      var empty = (av.filter && av.filter.type !== 'all') ? '这个合集里没有可显示的投稿。' :
        (av.keyword ? '这位 UP主 没有包含「' + av.keyword + '」的投稿。' : '这位 UP主 也没有返回任何投稿。');
      box.innerHTML = head + '<div class="bili-empty"><div class="et">没有视频</div><div class="ep">' + ee(empty) + '</div></div>';
      more.hidden = !ST.hasMore; more.disabled = false; more.textContent = '加载更多';
      foot.textContent = ST.hasMore ? '可以继续加载更多页' : '';
      return;
    }
    var filterLabel = '全部投稿';
    if(av.filter && av.filter.type === 'season') filterLabel = '合集：' + av.filter.name;
    else if(av.filter && av.filter.type === 'series') filterLabel = '系列：' + av.filter.name;
    var baseCount = (av.base || []).length;
    var meta;
    if(av.keyword){
      meta = 'UP主：' + ee(a.uname) + ' · 搜「' + ee(av.keyword) + '」· 匹配 ' + ST.results.length + ' 个 · 已加载 ' + baseCount + (av.total ? ' / 共 ' + av.total : '') + ' 个投稿';
    }else{
      meta = 'UP主：' + ee(a.uname) + ' · ' + ee(filterLabel) + ' · 已显示 ' + ST.results.length + (av.total ? ' / 共 ' + av.total : '') + ' 个视频';
    }
    if(ST.errorMsg) meta += ' · ' + ee(ST.errorMsg);
    if(av.colsError) meta += ' · 合集读取失败';
    box.innerHTML = head + '<div class="bili-meta">' + meta + '</div>' +
      ST.results.map(function(v, i){ return rowHTML(v, i); }).join('');
    more.hidden = !ST.hasMore;
    more.disabled = ST.loading;
    more.textContent = ST.loading ? '正在加载全部…' : '加载更多';
    foot.textContent = (ST.loading ? '正在加载剩余视频… · ' : '') + '这位 UP主 的全部投稿' + (filterLabel === '全部投稿' ? '' : ' · 当前：' + filterLabel) +
      ' · 点封面播放，点条目加入待看';
  }
  function renderAuthorCollectionsModal(){
    var av = ST.authorView; if(!av || !ST.author) return;
    var cols = av.collections || [];
    var title = '<div class="bili-mhd"><div class="bili-mt">合集和系列</div><button class="bili-mx" data-mx="1" type="button">✕</button></div>';
    var sub = '<div class="bili-mhsub">' + ee(ST.author.uname) + ' · ' + cols.length + (av.colTotal ? ' / ' + av.colTotal : '') + ' 个合集和系列</div>';
    var body = '';
    if(av.colsBusy && !cols.length){
      body = '<div class="bili-loading"><i></i>正在读取合集和系列…</div>';
    }else if(av.colsError && !cols.length){
      body = '<div class="bili-error">' + ee(av.colsError) + '<br><button type="button" data-acolretry="1">重试</button></div>';
    }else if(!cols.length){
      body = '<div class="bili-empty"><div class="et">没有公开的合集和系列</div><div class="ep">这位 UP主 目前没有公开的合集或系列。</div></div>';
    }else{
      body = '<div class="bili-collbox">' + cols.map(function(c){
        return '<button class="bili-collcard" type="button" data-acollkind="' + c.kind + '" data-acollid="' + ee(c.id) +
          '" data-acollname="' + ee(c.name) + '">' +
          '<span class="bili-collcov">' + (c.cover ? '<img src="' + ee(c.cover) + '" alt="" loading="lazy">' : (c.kind === 'season' ? '合集' : '系列')) + '</span>' +
          '<span class="bili-collinfo"><b>' + ee(c.name) + '</b><span>' + (c.kind === 'season' ? '合集' : '系列') +
          (c.total ? ' · ' + c.total + ' 个视频' : '') + (c.view ? ' · ' + fmtCount(c.view) + ' 播放' : '') +
          (c.fav ? ' · ' + fmtCount(c.fav) + ' 收藏' : '') + '</span></span>' +
          '</button>';
      }).join('') + '</div>';
      if(av.colHasMore) body += '<button class="bili-collmore" type="button" data-acolmore="1"' + (av.colsBusy ? ' disabled' : '') + '>' + (av.colsBusy ? '正在读取…' : '加载更多合集') + '</button>';
    }
    if(av.colsError && cols.length) body = '<div class="bili-catsnote">' + ee(av.colsError) + '</div>' + body;
    openModal(title + sub + body);
    ST.authorView.colsModalOpen = true;
  }
  function openAuthorCollectionsModal(){
    var av = ST.authorView; if(!av || !ST.author) return;
    if(!av.colsLoaded && !av.colsBusy) fetchAuthorCollections(true);
    renderAuthorCollectionsModal();
  }
  function selectAuthorChip(kind, id, name){
    var av = ST.authorView; if(!av) return;
    av.filter = (kind === 'all') ? { type:'all', id:'', name:'' } : { type:kind, id:String(id || ''), name:name || '' };
    av.keyword = ''; av.draft = '';
    var pane = Q('#biliPaneSearch'); if(pane) pane.scrollTop = 0;
    fetchAuthorVideos(1, true);
  }
  function selectAuthorCollection(kind, id, name){
    closeModal();
    var pane = Q('#biliPaneSearch'); if(pane) pane.scrollTop = 0;
    selectAuthorChip(kind, id, name);
  }
  function submitAuthorSearch(){
    var av = ST.authorView; if(!av || !ST.author) return;
    var input = Q('#biliAuthorQ');
    if(input) av.draft = input.value;
    var kw = String(av.draft || '').trim();
    av.draft = kw; av.keyword = kw;
    var pane = Q('#biliPaneSearch'); if(pane) pane.scrollTop = 0;
    if(av.filter && av.filter.type !== 'all'){
      av.filter = { type:'all', id:'', name:'' };
      fetchAuthorVideos(1, true);
      return;
    }
    ST.results = authorFilteredVideos(av.base || [], kw);
    renderResults();
  }
  function clearAuthorFilters(){
    var av = ST.authorView; if(!av) return;
    av.keyword = ''; av.draft = '';
    var pane = Q('#biliPaneSearch'); if(pane) pane.scrollTop = 0;
    if(!av.filter || av.filter.type === 'all'){
      ST.results = (av.base || []).slice();
      renderResults();
      return;
    }
    av.filter = { type:'all', id:'', name:'' };
    fetchAuthorVideos(1, true);
  }
  function setSearchMode(mode){
    if(mode !== 'video' && mode !== 'user' && mode !== 'topic') return;
    ST.searchMode = mode;
    ST.searchDirty = false;
    ST.author = null; ST.authorFrom = null;
    resetAuthorView();
    ST.filterBoxOpen = false; ST.filterPanel = '';
    ST.results = []; ST.seen = {}; ST.filtered = 0; ST.page = 1; ST.hasMore = true; ST.errorMsg = ''; ST.loading = false;
    ST.topic.focus = false;
    if(mode === 'topic'){
      ST.topic.recs = []; ST.topic.videos = []; ST.topic.picked = {}; ST.topic.expanded = {}; ST.resultsKind = 'topic';
    }else{
      ST.resultsKind = mode === 'user' ? 'user' : 'video';
    }
    ST.searchSeq++;
    saveUI(); renderSearchModes(); renderFilterToggle();
    var pane = Q('#biliPaneSearch'); if(pane) pane.scrollTop = 0;
    if(ST.q){
      if(mode === 'user') fetchUserSearch(1, true);
      else if(mode === 'topic') fetchTopicSearch(1, true);
      else fetchSearch(1, true);
    }else{
      if(mode === 'topic') ST.results = ST.topic.recs;
      renderResults();
    }
  }
  function openAuthorVideos(u, origin, keyword){
    if(!u) return;
    var name = String(u.uname || '').trim();
    if(!name) return;
    ST.authorFrom = origin || { mode:ST.searchMode, q:ST.q, smode:ST.searchMode };
    ST.searchDirty = false;
    ST.searchMode = 'user';
    ST.author = { mid:(u.mid == null ? '' : String(u.mid)), uname:name,
      face:normPic(u.face || u.pic || ''), fans:Number(u.fans) || 0, sign:cleanText(u.sign || '') };
    resetAuthorView(keyword || '');
    ST.filterBoxOpen = false; ST.filterPanel = '';
    ST.q = name; Q('#biliQ').value = name; updateQClear();
    saveJ(KEYS.last, { q:name });
    ST.results = []; ST.seen = {}; ST.filtered = 0; ST.page = 1; ST.hasMore = true; ST.errorMsg = ''; ST.loading = false;
    ST.searchSeq++;
    ST.resultsKind = 'video';
    if(ST.tab !== 'search'){
      ST.tab = 'search'; ST.view = 'main';
    }
    saveUI(); renderSearchModes(); renderFilterToggle(); applyMainUI();
    var pane = Q('#biliPaneSearch'); if(pane) pane.scrollTop = 0;
    fetchAuthorVideos(1, true);
    fetchAuthorCollections(true);
  }
  function backFromAuthor(){
    var o = ST.authorFrom || { mode:'user', q:ST.q || '' };
    var target = o.mode;
    if(target !== 'video' && target !== 'topic' && target !== 'user' && target !== 'picked') target = 'user';
    ST.author = null; ST.authorFrom = null;
    resetAuthorView();
    ST.filterBoxOpen = false; ST.filterPanel = '';
    if(target === 'picked'){
      ST.searchMode = (o.smode === 'video' || o.smode === 'user' || o.smode === 'topic') ? o.smode : ST.searchMode;
      ST.q = String(o.q || ''); if(Q('#biliQ')) Q('#biliQ').value = ST.q; updateQClear();
      ST.results = []; ST.seen = {}; ST.filtered = 0; ST.page = 1; ST.hasMore = true; ST.errorMsg = ''; ST.loading = false;
      ST.searchDirty = true; ST.searchSeq++;
      ST.topic.focus = false;
      ST.tab = 'picked'; ST.view = 'main';
      saveJ(KEYS.last, { q:ST.q });
      saveUI(); renderSearchModes(); renderFilterToggle(); applyMainUI();
      var paneP = Q('#biliPanePicked'); if(paneP) paneP.scrollTop = 0;
      renderPicked();
      return;
    }
    ST.searchDirty = false;
    ST.searchMode = target;
    ST.q = String(o.q || ''); Q('#biliQ').value = ST.q; updateQClear();
    saveJ(KEYS.last, { q:ST.q });
    ST.results = []; ST.seen = {}; ST.filtered = 0; ST.page = 1; ST.hasMore = true; ST.errorMsg = ''; ST.loading = false;
    ST.searchSeq++;
    if(target === 'topic'){
      ST.topic.focus = false;
      ST.results = ST.topic.recs;
      ST.resultsKind = 'topic';
      saveUI(); renderSearchModes(); renderFilterToggle();
      var pane0 = Q('#biliPaneSearch'); if(pane0) pane0.scrollTop = 0;
      renderResults();
      return;
    }
    ST.resultsKind = target === 'user' ? 'user' : 'video';
    saveUI(); renderSearchModes(); renderFilterToggle();
    var pane = Q('#biliPaneSearch'); if(pane) pane.scrollTop = 0;
    if(ST.q){
      if(target === 'user') fetchUserSearch(1, true); else fetchSearch(1, true);
    }else{
      renderResults();
    }
  }
  function fetchMoreResults(){
    if(ST.loading || !ST.hasMore) return;
    if(ST.searchMode === 'topic') return;
    var next = ST.page + 1;
    if(ST.searchMode === 'user' && ST.author) fetchAuthorVideos(next, false);
    else if(ST.searchMode === 'user') fetchUserSearch(next, false);
    else fetchSearch(next, false);
  }
  function retrySearch(){
    if(ST.searchMode === 'topic'){
      fetchTopicSearch(1, true);
    }else if(ST.searchMode === 'user'){
      if(ST.author) fetchAuthorVideos(1, true); else fetchUserSearch(1, true);
    } else {
      fetchSearch(1, true);
    }
  }
  function searchNow(q, reset){
    q = String(q || '').trim();
    var mode = ST.searchMode;
    if(!q){ tip(mode === 'user' ? '输入UP主名字' : (mode === 'topic' ? '输入主题，比如 高数、Python' : '输入课程名，比如 高数')); return; }
    var bv = bvOf(q);
    if(bv){
      Q('#biliQ').value = bv;
      updateQClear();
      openVideo({ bvid: bv, title: '', author: '', pic: '', duration: '' }, {});
      return;
    }
    ST.q = q; Q('#biliQ').value = q; updateQClear();
    ST.author = null; ST.authorFrom = null;
    ST.searchDirty = false;
    saveJ(KEYS.last, { q: q });
    if(mode === 'topic'){ ST.topic.focus = false; fetchTopicSearch(1, true); }
    else if(mode === 'user') fetchUserSearch(reset ? 1 : ST.page + 1, reset);
    else fetchSearch(reset ? 1 : ST.page + 1, reset);
  }
  function updateQClear(){
    var inp = Q('#biliQ'), b = Q('#biliQClear');
    if(b) b.hidden = !(inp && inp.value);
  }

  /* ---------------- 待看 ---------------- */
  function togglePick(v, rowEl){
    if(!v || !v.bvid) return;
    var i = pickedIndex(v.bvid);
    if(i >= 0){ ST.picked.splice(i, 1); tip('已从待看移除'); }
    else {
      var nv = copyVideo(v);
      nv.cat = pickCatFor(v);
      ST.picked.push(nv);
      tip(nv.cat ? ('已加入「' + nv.cat + '」') : '已加入待看');
    }
    savePicked();
    updateChrome();
    if(rowEl) rowEl.classList.toggle('sel', isPicked(v.bvid));
    if(ST.tab === 'picked' && ST.view === 'main') renderPicked();
  }
  function followedStripHTML(){
    if(!ST.followed.length){
      return '<button class="bili-followguide" type="button" data-follow-guide="1">' +
        '<span class="bili-followplus">＋</span>' +
        '<span class="bili-followguidtxt"><b>关注UP主</b>' +
        '<i>在UP主主页或按主题的UP主卡片点「关注」，这里就会出现快捷入口</i></span></button>';
    }
    var rows = ST.followed.map(function(u){
      var img = u.face ? '<img src="' + ee(u.face) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">' : '';
      return '<div class="bili-fuser">' +
        '<button class="bili-fopen" type="button" data-followopen="' + ee(String(u.mid)) + '">' +
        '<span class="bili-uavatar bili-favatar">UP' + img + '</span>' +
        '<span class="bili-fname">' + ee(u.uname) + '</span></button></div>';
    }).join('');
    return '<div class="bili-followsec">' +
      '<div class="bili-followhd"><span class="bili-rowlabel">关注的UP主</span>' +
      '<span class="bili-followtip">本机关注 · 点开看TA的全部投稿</span></div>' +
      '<div class="bili-followstrip">' + rows + '</div></div>';
  }
  function renderPicked(){
    var box = Q('#biliPanePicked'); if(!box) return;
    ensureCatValid();
    var followHTML = followedStripHTML();
    if(!ST.picked.length){
      box.innerHTML = '<div class="bili-paneHead"><div class="bili-paneTitle">待看</div></div>' + followHTML +
        '<div class="bili-empty"><div class="et">还没有选视频</div>' +
        '<div class="ep">在「找课」里点视频加入。选好后点下面的「开始看」。</div></div>';
      return;
    }
    var cats = allCats(), none = uncatCount(), idxs = pickedViewIndices();
    var chips = '';
    var buckets = cats.length + (none > 0 ? 1 : 0);
    if(buckets > 1){
      chips = '<div class="bili-cats">' +
        '<button class="bili-cat' + (ST.cat === '__all' ? ' on' : '') + '" type="button" data-cat="__all">全部' +
        '<span class="bili-catn">' + ST.picked.length + '</span></button>' +
        cats.map(function(c){
          return '<button class="bili-cat' + (ST.cat === c ? ' on' : '') + '" type="button" data-cat="' + ee(c) + '">' +
            ee(c) + '<span class="bili-catn">' + catCount(c) + '</span></button>';
        }).join('') +
        (none ? '<button class="bili-cat' + (ST.cat === '__none' ? ' on' : '') + '" type="button" data-cat="__none">未分类' +
          '<span class="bili-catn">' + none + '</span></button>' : '') +
        '</div>';
    }
    var title = '待看';
    if(ST.cat === '__none') title += ' · 未分类';
    else if(ST.cat !== '__all') title += ' · ' + ST.cat;
    var head = '<div class="bili-paneHead"><div class="bili-paneTitle">' + ee(title) + '</div>' +
      (idxs.length ? '<button class="bili-miniLink" type="button" data-batch="1">导出文字稿</button>' : '') + '</div>';
    if(!idxs.length){
      box.innerHTML = head + followHTML + chips + '<div class="bili-empty"><div class="et">这个分类里没有视频</div></div>';
      return;
    }
    box.innerHTML = head + followHTML + chips + idxs.map(function(ai, vi){
      var v = ST.picked[ai];
      var img = v.pic ? '<img src="' + ee(v.pic) + '" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">' : '';
      return '<div class="bili-row bili-pickrow" data-pi="' + ai + '" data-vi="' + vi + '">' +
        '<div class="bili-thumb"><div class="ph" aria-hidden="true">无封面</div>' + img +
        (v.duration ? '<span class="dur">' + ee(v.duration) + '</span>' : '') +
        '<span class="play">▶</span></div>' +
        '<div class="bili-info"><div class="bili-ititle">' + ee(v.title || v.bvid) + '</div>' +
        '<div class="bili-pickmeta">' + (v.author ? '<span>' + ee(v.author) + '</span>' : '') +
        (v.play ? '<span>' + ee(fmtCount(v.play)) + ' 播放</span>' : '') +
        '<button class="bili-catbadge" type="button" data-move="' + ai + '">' + ee(v.cat || '未分类') + '</button></div></div>' +
        '<div class="bili-pickacts"><button type="button" data-rm="1" data-pi2="' + ai + '" aria-label="移除">✕</button></div></div>';
    }).join('');
  }
  function playPicked(vi){
    var list = visiblePicked();
    if(vi < 0 || vi >= list.length) return;
    openVideo(list[vi], { queue: list, qi: vi });
  }
  function startBarQueue(){
    var list = barPicked();
    if(!list.length) return;
    openVideo(list[0], { queue: list, qi: 0 });
  }
  function renderBar(){
    var bar = Q('#biliBar'); if(!bar) return;
    var list = barPicked();
    var show = ST.view === 'main' && ST.tab !== 'notes' && list.length > 0;
    bar.hidden = !show;
    if(show){
      var t = Q('#biliBarTxt');
      var kind = (ST.tab === 'picked' && ST.cat !== '__all') ? '本分类' : '待看';
      if(t) t.innerHTML = kind + ' <b>' + list.length + '</b> 个';
      var cb = Q('#biliBarClear');
      if(cb) cb.textContent = (ST.tab === 'picked' && ST.cat !== '__all') ? '清空本类' : '清空';
    }
  }
  function renderTabs(){
    var tabs = Q('#biliTabs'); if(!tabs) return;
    tabs.querySelectorAll('.bili-tab').forEach(function(b){
      b.classList.toggle('on', b.dataset.tab === ST.tab);
    });
    var pn = Q('#biliPickedN'); if(pn) pn.textContent = ST.picked.length ? '(' + ST.picked.length + ')' : '';
    var nn = Q('#biliNotesN'); var c = noteCount(); if(nn) nn.textContent = c ? '(' + c + ')' : '';
    renderFilterToggle();
  }
  function updateChrome(){ renderTabs(); renderBar(); }
  function applyMainUI(){
    var isMain = ST.view === 'main';
    Q('#biliBody').hidden = !isMain;
    Q('#biliTabs').hidden = !isMain;
    Q('#biliSearchWrap').hidden = !isMain || ST.tab !== 'search';
    var smodes = Q('#biliSearchModes'); if(smodes) smodes.hidden = !isMain || ST.tab !== 'search';
    Q('#biliPaneSearch').hidden = ST.tab !== 'search';
    Q('#biliPanePicked').hidden = ST.tab !== 'picked';
    Q('#biliPaneNotes').hidden = ST.tab !== 'notes';
    Q('#biliPlayView').hidden = isMain;
    Q('#biliAcct').hidden = false;
    if(isMain){
      if(ST.tab === 'notes'){
        Q('#biliTitle').textContent = '导图';
        Q('#biliSub').textContent = '关键词导图 · 平时学习用';
      }else{
        Q('#biliTitle').textContent = '看网课';
        Q('#biliSub').textContent = '只搜学习内容，不看娱乐推荐';
      }
      Q('#biliAcct').hidden = false;
    }
    if(NO_BILI){
      Q('#biliTabs').hidden = true;
      Q('#biliSearchWrap').hidden = true;
      var smw = Q('#biliSearchModes'); if(smw) smw.hidden = true;
      var gd = Q('#biliGuide'); if(gd) gd.hidden = true;
      var ac = Q('#biliAcct'); if(ac) ac.hidden = true;
      var stb = Q('#biliSet'); if(stb) stb.hidden = true;
      Q('#biliBody').hidden = false;
      Q('#biliPaneSearch').hidden = true;
      Q('#biliPanePicked').hidden = true;
      Q('#biliPaneNotes').hidden = false;
      Q('#biliPlayView').hidden = true;
      if(isMain){
        Q('#biliTitle').textContent = '导图';
        Q('#biliSub').textContent = '把关键词连成自己的结构';
      }
    }
    renderTabs(); renderBar();
  }
  function setTab(t){
    if(t !== 'search' && t !== 'picked' && t !== 'notes') return;
    if(t !== 'search'){ ST.filterBoxOpen = false; ST.filterPanel = ''; }
    ST.tab = t;
    if(t === 'picked') renderPicked();
    if(t === 'notes') renderNotes();
    if(t === 'search'){
      if(ST.searchDirty){
        ST.searchDirty = false;
        if(ST.q){
          if(ST.searchMode === 'topic'){
            ST.results = ST.topic.recs;
            ST.resultsKind = 'topic';
            ST.topic.focus = false;
            renderResults();
          }else if(ST.searchMode === 'user'){
            fetchUserSearch(1, true);
          }else{
            fetchSearch(1, true);
          }
        }else{
          renderResults();
        }
      }
      syncRowSelection();
    }
    saveUI();
    applyMainUI();
  }

  /* ---------------- 导图（关键词 + 结构节点） ----------------
     看课时只记几个字的关键词，不抄句子、不放图片。
     导图按章节 / 自己的结构把关键词排成树：是什么、为什么、包含什么、用来干什么；
     有流程就分之前 / 之中 / 之后；拆不开就用主观客观、内部外部、直接间接。
     一张导图代替一本书：按章节找自己卡住的地方，想不起来就回播放页看。 */
  function groupKey(bvid, cid){ return String(bvid) + '|' + String(cid || '0'); }
  function currentPartName(){
    try{ if(ST.parts && ST.parts[ST.partIdx]) return ST.parts[ST.partIdx].part || ''; }catch(e){}
    return '';
  }
  function noteHas(g){
    if(!g || !Array.isArray(g.items)) return false;
    if(g.mapOpened) return true;
    for(var i = 0; i < g.items.length; i++){
      var it = g.items[i];
      if(it && it.kind !== 'chapter') return true;
    }
    return false;
  }
  function snapshotChapters(list){
    return (list || []).filter(function(c){ return c && c.content != null && Number(c.from) >= 0; })
      .map(function(c){ return { from:Number(c.from) || 0, content:String(c.content || '').trim() }; })
      .sort(function(a,b){ return a.from - b.from; });
  }
  var MAP_PALETTE = [
    { c:'#7ab3e0', bg:'rgba(122,179,224,.10)', bd:'rgba(122,179,224,.55)' },
    { c:'#d8c08a', bg:'rgba(216,192,138,.10)', bd:'rgba(216,192,138,.55)' },
    { c:'#8bb99f', bg:'rgba(139,185,159,.10)', bd:'rgba(139,185,159,.55)' },
    { c:'#b99bc9', bg:'rgba(185,155,201,.10)', bd:'rgba(185,155,201,.55)' },
    { c:'#d6a48c', bg:'rgba(214,164,140,.10)', bd:'rgba(214,164,140,.55)' },
    { c:'#82b6bd', bg:'rgba(130,182,189,.10)', bd:'rgba(130,182,189,.55)' }
  ];
  function mapNextId(g){
    g.seq = Number(g.seq) || 0;
    g.seq++;
    return 'n' + g.seq;
  }
  function normalizeMap(g, save){
    if(!g || !Array.isArray(g.items)) return false;
    var changed = false;
    if(typeof g.seq !== 'number'){ g.seq = 0; changed = true; }
    var seen = {};
    g.items.forEach(function(it, i){
      if(!it || typeof it !== 'object'){ it = g.items[i] = {}; changed = true; }
      if(typeof it.id !== 'string' || !it.id || seen[it.id]){ it.id = mapNextId(g); changed = true; }
      seen[it.id] = true;
      if(it.parent === undefined){ it.parent = null; changed = true; }
      if(it.parent !== null && typeof it.parent !== 'string'){ it.parent = null; changed = true; }
      if(it.kind !== 'kw' && it.kind !== 'node' && it.kind !== 'chapter'){ it.kind = 'kw'; changed = true; }
      if(it.t === undefined || it.t === null || isNaN(Number(it.t))){ it.t = -1; changed = true; }
      if(typeof it.text !== 'string'){ it.text = String(it.text == null ? '' : it.text); changed = true; }
    });
    g.items.forEach(function(it){
      if(it.parent && !seen[it.parent]){ it.parent = null; changed = true; }
    });
    if(changed && save !== false) saveNotes();
    return changed;
  }
  function buildChapterNodes(g){
    if(!g || !Array.isArray(g.items)) return false;
    if(!Array.isArray(g.chapters) || !g.chapters.length) return false;
    if(g.chaptersBuilt || g.items.some(function(it){ return it.kind === 'chapter'; })){ g.chaptersBuilt = true; return false; }
    var chapters = snapshotChapters(g.chapters);
    if(!chapters.length) return false;
    var nodes = chapters.map(function(c){
      return { id:mapNextId(g), parent:null, text:c.content, kind:'chapter', t:c.from, at:Date.now() };
    });
    g.items.forEach(function(it){
      if(it.kind !== 'kw' || it.parent) return;
      var t = Math.max(0, Number(it.t) || 0), found = null;
      for(var i = 0; i < nodes.length; i++){
        if(Number(nodes[i].t) <= t) found = nodes[i]; else break;
      }
      if(found) it.parent = found.id;
    });
    g.items = nodes.concat(g.items);
    g.chaptersBuilt = true;
    return true;
  }
  function ensureMapForGroup(g){
    if(!g) return false;
    var changed = normalizeMap(g, false);
    if(Array.isArray(g.chapters) && g.chapters.length && !g.chaptersBuilt){
      if(buildChapterNodes(g)) changed = true;
    }
    if(changed) saveNotes();
    return changed;
  }
  function applyGroupChapters(g, chapters){
    if(!g) return;
    g.chapters = snapshotChapters(chapters);
    normalizeMap(g, false);
    buildChapterNodes(g);
    g.updatedAt = Date.now();
    saveNotes();
  }
  var mapChapterBusy = {}, mapChapterFail = {};
  function ensureGroupChapters(g, cb){
    if(NO_BILI){ if(cb) cb(false); return; }
    if(!g) return;
    if(g.local || g.bvid === 'local'){ g.chapters = []; if(cb) cb(false); return; }
    if(Array.isArray(g.chapters)){ if(cb) cb(false); return; }
    var key = groupKey(g.bvid, g.cid);
    if(mapChapterBusy[key] || mapChapterFail[key]) return;
    mapChapterBusy[key] = true;
    fetchPlayerV2(g.cid, { bvid:g.bvid }).then(function(pd){
      delete mapChapterBusy[key];
      var cur = ST.notes[key];
      if(!cur){ if(cb) cb(false); return; }
      applyGroupChapters(cur, (pd && pd.view_points) || []);
      if(cb) cb(true);
      if(ST.view === 'play') renderVNotes();
      if(ST.view === 'main' && ST.tab === 'notes') renderNotes();
      if(ST.mapKey === key) renderMapView(false);
    }, function(){
      delete mapChapterBusy[key];
      mapChapterFail[key] = 1;
      if(cb) cb(false);
    });
  }
  function enrichMapChapters(){
    if(NO_BILI) return;
    if(ST.view !== 'main' || ST.tab !== 'notes') return;
    var arr = notesGroups(), n = 0;
    arr.forEach(function(x){
      if(n >= 3 || Array.isArray(x.g.chapters) || x.g.local || x.g.bvid === 'local') return;
      if(mapChapterBusy[x.key] || mapChapterFail[x.key]) return;
      n++;
      ensureGroupChapters(x.g);
    });
  }
  function ensureNoteGroup(){
    if(!ST.video || !ST.video.bvid) return null;
    var cid = ST.video.cid || '0';
    var key = groupKey(ST.video.bvid, cid);
    var g = ST.notes[key];
    if(!g) g = ST.notes[key] = { bvid:ST.video.bvid, cid:cid, title:'', part:'', author:'', pic:'', items:[], flow:'', seq:0 };
    if(!Array.isArray(g.items)) g.items = [];
    if(typeof g.flow !== 'string') g.flow = '';
    g.title = ST.video.title || g.title || ST.video.bvid;
    g.part = currentPartName() || g.part || '';
    g.author = ST.video.author || g.author || '';
    g.pic = ST.video.pic || g.pic || '';
    if(String(cid) === String(ST.video.cid) && ST.pv && !Array.isArray(g.chapters)){
      g.chapters = snapshotChapters(ST.chapters);
    }
    normalizeMap(g, false);
    return g;
  }
  var KEYWORD_MAX = 24;
  function mapFindNode(g, id){
    if(!g || !Array.isArray(g.items) || id === '') return null;
    for(var i = 0; i < g.items.length; i++) if(g.items[i].id === id) return g.items[i];
    return null;
  }
  function mapChapterNodeAt(g, t){
    var best = null;
    for(var i = 0; i < g.items.length; i++){
      var it = g.items[i];
      if(it.kind === 'chapter' && Number(it.t) <= t){
        if(!best || Number(it.t) > Number(best.t)) best = it;
      }
    }
    return best;
  }
  function addKeywords(t, text){
    if(!ST.video || !ST.video.bvid) return 0;
    text = String(text || '').trim();
    if(!text){ tip('先写几个关键词'); return 0; }
    var parts = text.split(/[，,、;；\n]+/).map(function(x){ return x.replace(/\s+/g, ' ').trim(); }).filter(Boolean);
    if(!parts.length){ tip('先写几个关键词'); return 0; }
    var g = ensureNoteGroup(); if(!g) return 0;
    ensureMapForGroup(g);
    var at = Math.max(0, Math.floor(Number(t) || 0));
    var parent = mapChapterNodeAt(g, at);
    var tooLong = 0, added = 0;
    parts.forEach(function(kw){
      if(kw.length > KEYWORD_MAX){ tooLong++; return; }
      var exists = g.items.some(function(it){ return it.kind === 'kw' && Math.floor(Number(it.t) || 0) === at && String(it.text) === kw; });
      if(exists) return;
      g.items.push({ id:mapNextId(g), parent:parent ? parent.id : null, text:kw, kind:'kw', t:at, at:Date.now() });
      added++;
    });
    if(added){
      g.updatedAt = Date.now();
      saveNotes(); updateChrome();
      if(ST.view === 'play' && ST.video) renderVNotes();
      if(ST.tab === 'notes' && ST.view === 'main') renderNotes();
    }
    if(tooLong) tip((added ? ('有 ' + tooLong + ' 个太长，只记下 ' + added + ' 个；') : '关键词尽量短一点，') + '导图里只放关键词');
    else if(!added) tip('这些关键词已经记过');
    return added;
  }
  function deleteNote(key, idx){
    var g = ST.notes[key]; if(!g || !Array.isArray(g.items)) return;
    ensureMapForGroup(g);
    var it = g.items[idx]; if(!it) return;
    g.items.forEach(function(x){ if(x.parent === it.id) x.parent = it.parent || null; });
    g.items.splice(idx, 1);
    if(!noteHas(g)) delete ST.notes[key];
    else g.updatedAt = Date.now();
    saveNotes(); updateChrome();
    if(ST.view === 'play') renderVNotes();
    if(ST.tab === 'notes' && ST.view === 'main') renderNotes();
  }
  function notesGroups(){
    var arr = [];
    for(var k in ST.notes){
      var g = ST.notes[k];
      if(!noteHas(g)) continue;
      arr.push({ key:k, g:g });
    }
    arr.sort(function(a,b){ return ((b.g.updatedAt || 0) - (a.g.updatedAt || 0)); });
    return arr;
  }
  function mapChildren(g){
    var kids = { '': [] }, seen = {};
    g.items.forEach(function(it){ if(it && it.id) seen[it.id] = it; });
    g.items.forEach(function(it){
      if(!it || !it.id) return;
      var p = (it.parent && seen[it.parent]) ? it.parent : '';
      if(!kids[p]) kids[p] = [];
      kids[p].push(it);
    });
    return kids;
  }
  function mapNodeCount(g){
    var n = 0;
    (g.items || []).forEach(function(it){ if(it.kind !== 'chapter') n++; });
    return n;
  }
  function mapDateText(ts){
    try{
      var d = new Date(Number(ts) || 0);
      if(!d.getFullYear()) return '';
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }catch(e){ return ''; }
  }
  function renderNotes(){
    var box = Q('#biliPaneNotes'); if(!box) return;
    var arr = notesGroups();
    var head = '<div class="bili-paneTitle">导图</div>' +
      (NO_BILI
        ? '<div class="bili-noteTop">把想法、重点和关键词连成自己的结构。<br>' +
          '点「新建导图」，先写主题，再一层层加子节点；想不起来就回来补。<br>' +
          '一张导图代替一本书：回忆成功一次，记得越牢。</div>'
        : '<div class="bili-noteTop">平时学习：点「新建导图」，用自己的结构记关键词、贴图、做自测。<br>' +
          '看课时：点「＋ 关键词」只记几个字，再回来按章节和自己的结构连起来。<br>' +
          '一张导图代替一本书：想不起来就回看；回忆成功一次，记得越牢。</div>') +
      '<div class="bili-noteBtns">' +
      '<button class="bili-mapbtn" data-newmap="1" type="button">＋ 新建导图</button>' +
      '<button class="bili-miniBtn" data-method="1" type="button">看方法</button></div>';
    var undoBar = '';
    if(ST.libUndo){
      undoBar = '<div class="bili-libundo"><span>已删除导图「' + ee(ST.libUndo.text) + '」</span><button type="button" data-cardundo="1">撤回</button></div>';
    }
    if(!arr.length){
      box.innerHTML = head + undoBar + '<div class="bili-empty"><div class="et">还没有导图</div>' +
        '<div class="ep">' + (NO_BILI ? '点上面的「新建导图」，做一张自己的学习导图。' : '点上面的「新建导图」，做一张自己的学习导图；看 B 站视频时，在播放页点「导图」也能记。') + '</div></div>';
      return;
    }
    box.innerHTML = head + undoBar + arr.map(function(x){
      var g = x.g;
      ensureMapForGroup(g);
      var kids = mapChildren(g);
      var rootKids = kids[''] || [];
      var kws = (g.items || []).filter(function(it){ return it.kind === 'kw'; }).length;
      var nodes = mapNodeCount(g);
      var local = !!g.local || g.bvid === 'local';
      var chips = rootKids.slice(0, 8).map(function(it){ return '<span>' + ee(it.text || '输入文字') + '</span>'; }).join('');
      var meta = local ? ('个人导图 · ' + nodes + ' 个节点') :
        (NO_BILI ? ('关键词导图 · ' + kws + ' 个关键词' + (nodes > kws ? ' · ' + nodes + ' 个节点' : ''))
                 : (ee(g.bvid) + ' · ' + kws + ' 个关键词' + (nodes > kws ? ' · ' + nodes + ' 个节点' : '')));
      return '<div class="bili-mapcard">' +
        '<div class="mchead"><div class="mct">' + ee(g.rootText || g.title || g.bvid) + (g.part ? ' · ' + ee(g.part) : '') + '</div>' +
        '<button class="bili-mapexportcard" type="button" data-mapexport="' + ee(x.key) + '">导出</button></div>' +
        '<div class="mcs">' + meta + ((g.updatedAt && mapDateText(g.updatedAt)) ? ' · 更新 ' + mapDateText(g.updatedAt) : '') + '</div>' +
        (chips ? '<div class="mcp">' + chips + '</div>' : '') +
        '<div class="bili-mapact"><button class="bili-mapbtn" type="button" data-mapopen="' + ee(x.key) + '">打开导图</button>' +
        ((local || NO_BILI) ? '' : '<button class="bili-mapcourse" type="button" data-mapcourse="' + ee(x.key) + '">看课程</button>') +
        '<button class="bili-mapdel" type="button" data-mapdel="' + ee(x.key) + '">删除</button>' +
        '</div></div>';
    }).join('');
    enrichMapChapters();
  }
  function createLocalMap(){
    var n = Date.now().toString(36) + Math.floor(Math.random() * 1000).toString(36);
    var key = 'local|m' + n;
    var g = {
      bvid:'local', cid:'m' + n, local:true, title:'新导图', part:'', author:'', pic:'',
      items:[], flow:'', seq:0, mapOpened:true, rootText:'', rootCollapsed:false,
      chapters:[], updatedAt:Date.now()
    };
    ST.notes[key] = g;
    saveNotes(); updateChrome();
    setTab('notes');
    openMapEditor(key);
  }
  function deleteMapCard(key){
    var g = ST.notes[key]; if(!g) return;
    var title = g.rootText || g.title || g.bvid || '导图';
    if(ST.mapKey === key) closeMapView();
    if(ST.libUndoTimer){ clearTimeout(ST.libUndoTimer); ST.libUndoTimer = null; }
    ST.libUndo = { key:key, g:g, text:title };
    ST.libUndoTimer = setTimeout(function(){
      ST.libUndoTimer = null; ST.libUndo = null;
      if(ST.view === 'main' && ST.tab === 'notes') renderNotes();
    }, 8000);
    delete ST.notes[key];
    saveNotes(); updateChrome();
    if(ST.view === 'main' && ST.tab === 'notes') renderNotes();
  }
  function undoDeleteMapCard(){
    var u = ST.libUndo; if(!u) return;
    if(ST.libUndoTimer){ clearTimeout(ST.libUndoTimer); ST.libUndoTimer = null; }
    ST.libUndo = null;
    ST.notes[u.key] = u.g;
    saveNotes(); updateChrome();
    if(ST.view === 'main' && ST.tab === 'notes') renderNotes();
  }
  /* ---------------- 导图全屏编辑（节点增删改 / 折叠 / 自测） ---------------- */
  var mapGesture = { pointers:{}, active:false, moved:false, startX:0, startY:0, lastX:0, lastY:0, startDist:0, startZoom:1, startMidX:0, startMidY:0, startStageX:0, startStageY:0 };
  var mapImgCallbacks = {};
  function mapImgSrc(v){
    if(!v) return '';
    v = String(v);
    if(/^data:image\//i.test(v) || /^https?:\/\//i.test(v)) return v;
    return 'https://xww-img.local/' + encodeURIComponent(v) + '.jpg';
  }
  function mapImgOf(g, id){
    if(id === '') return g.rootImg || '';
    var n = mapFindNode(g, id);
    return n ? (n.img || '') : '';
  }
  function mapApplyImage(g, id, val){
    if(!g) return;
    if(id === '') g.rootImg = val || '';
    else { var n = mapFindNode(g, id); if(!n) return; n.img = val || ''; }
    g.updatedAt = Date.now();
    saveNotes(); updateChrome();
    if(ST.mapKey && ST.notes[ST.mapKey] === g) renderMapView(false);
  }
  function mapRemoveImage(g, id){
    if(!g) return;
    if(id !== '' && !mapFindNode(g, id)) return;
    if(!window.confirm('去掉这张图片？')) return;
    mapApplyImage(g, id, '');
  }
  function mapShowImageSheet(id){
    var g = ST.notes[ST.mapKey]; if(!g) return;
    ST.mapImgFor = id;
    var sheet = Q('#biliMapImgSheet'); if(!sheet) return;
    var title = Q('#biliMapImgTitle');
    if(title){
      var nm = id === '' ? (g.rootText || g.title || '主题') : (((mapFindNode(g, id) || {}).text) || '节点');
      title.textContent = '给「' + nm + '」加图片';
    }
    var rm = Q('#biliMapImgRemove');
    if(rm) rm.hidden = !mapImgOf(g, id);
    sheet.hidden = false;
  }
  function mapHideImageSheet(){ var sheet = Q('#biliMapImgSheet'); if(sheet) sheet.hidden = true; ST.mapImgFor = null; }
  function mapPickImage(mode){
    var key = ST.mapKey, id = ST.mapImgFor;
    if(!key || id === null || id === undefined) return;
    var g = ST.notes[key]; if(!g) return;
    mapHideImageSheet();
    var cb = 'mi' + Date.now().toString(36) + Math.floor(Math.random() * 1000);
    mapImgCallbacks[cb] = { key:key, id:id };
    if(window.Bili && typeof window.Bili.pickImage === 'function'){
      try{ window.Bili.pickImage(mode === 'camera' ? 'camera' : 'gallery', cb); }
      catch(e){ delete mapImgCallbacks[cb]; tip('打不开相册/相机'); }
      return;
    }
    mapPickImageFallback(mode, cb);
  }
  function mapPickImageFallback(mode, cb){
    var input = document.createElement('input');
    input.type = 'file'; input.accept = 'image/*';
    if(mode === 'camera') input.setAttribute('capture', 'environment');
    input.style.display = 'none';
    document.body.appendChild(input);
    input.onchange = function(){
      var f = input.files && input.files[0]; try{ input.remove(); }catch(e){}
      if(!f){ delete mapImgCallbacks[cb]; return; }
      var reader = new FileReader();
      reader.onload = function(){
        var dataUrl = String(reader.result || '');
        var img = new Image();
        img.onload = function(){
          try{
            var mw = 1600, w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
            var sc = Math.min(1, mw / Math.max(w, h));
            var c = document.createElement('canvas');
            c.width = Math.max(1, Math.round(w * sc)); c.height = Math.max(1, Math.round(h * sc));
            var cx = c.getContext('2d'); cx.drawImage(img, 0, 0, c.width, c.height);
            var out = c.toDataURL('image/jpeg', 0.82);
            if(window.__xwwImagePicked) window.__xwwImagePicked(cb, out, '');
          }catch(e){ if(window.__xwwImagePicked) window.__xwwImagePicked(cb, dataUrl, ''); }
        };
        img.onerror = function(){ if(window.__xwwImagePicked) window.__xwwImagePicked(cb, dataUrl, ''); };
        img.src = dataUrl;
      };
      reader.onerror = function(){ if(window.__xwwImagePicked) window.__xwwImagePicked(cb, '', '读取失败'); };
      reader.readAsDataURL(f);
    };
    try{ input.click(); }catch(e){ delete mapImgCallbacks[cb]; tip('这里打不开文件选择'); }
  }
  window.__xwwImagePicked = function(cb, imgId, err){
    var t = mapImgCallbacks[cb]; delete mapImgCallbacks[cb];
    if(err && err !== 'cancel'){ tip('图片没加进来：' + err); return; }
    if(err === 'cancel' || !imgId) return;
    if(!t) return;
    var g = ST.notes[t.key]; if(!g) return;
    if(t.id !== '' && !mapFindNode(g, t.id)){ tip('这个节点已经不在了'); return; }
    mapApplyImage(g, t.id, imgId);
    tip('图片已加入导图');
  };
  function mapNodeHtml(g, kids, id, depth, branchIdx){
    var isRoot = (id === '');
    var node = null;
    if(!isRoot){
      node = mapFindNode(g, id);
      if(!node) return '';
    }
    var children = kids[id || ''] || [];
    var text = isRoot ? (g.rootText || g.title || g.bvid || '主题') : node.text;
    var collapsed = isRoot ? !!g.rootCollapsed : !!node.collapsed;
    var editing = (ST.mapEditId !== null && ST.mapEditId === id);
    var cls = 'mmnode' + (isRoot ? ' root' : (' k-' + node.kind));
    if(ST.mapSel !== null && ST.mapSel === id) cls += ' sel';
    var revealed = isRoot || !ST.mapSelfTest || node.kind === 'chapter' || !!ST.mapRevealed[id];
    if(revealed) cls += ' reveal';
    var nodeImg = isRoot ? (g.rootImg || '') : (node.img || '');
    var style = '';
    if(isRoot) style = '--ln:rgba(201,175,131,.34);--txc:#eadfc8;--bgc:rgba(201,175,131,.12);';
    else if(depth === 1){
      var p = MAP_PALETTE[(branchIdx || 0) % MAP_PALETTE.length];
      style = '--ln:' + p.bd + ';--txc:' + p.c + ';--bgc:' + p.bg + ';';
    }
    var fold = children.length ? '<button class="mmfold" type="button" data-mfold="' + ee(id) + '" aria-label="折叠">' + (collapsed ? '＋' : '－') + '</button>' : '';
    var inner;
    if(editing){
      var lim = isRoot ? 40 : (node.kind === 'chapter' ? 40 : KEYWORD_MAX);
      inner = '<input class="mmedit" type="text" maxlength="' + lim + '" value="' + ee(text) + '" data-editid="' + ee(id) + '" data-branch="' + (depth === 0 ? '' : (branchIdx || 0)) + '" placeholder="输入文字" enterkeyhint="done" autocomplete="off" spellcheck="false">';
    } else {
      var emptyText = !String(text || '').trim();
      var imgsrc = nodeImg ? mapImgSrc(nodeImg) : '';
      inner = '<button class="' + cls + (imgsrc ? ' has-img' : '') + '" type="button" data-mid="' + ee(id) + '" data-branch="' + (depth === 0 ? '' : (branchIdx || 0)) + '"><span class="mnode-t' + (emptyText ? ' mnode-empty' : '') + '">' + ee(emptyText ? '输入文字' : text) + '</span>' + (imgsrc ? '<img class="mmimg" src="' + ee(imgsrc) + '" alt="" crossorigin="anonymous" loading="lazy">' : '') + '</button>';
    }
    var plus = (ST.mapSel !== null && ST.mapSel === id)
      ? '<button class="mmplus" type="button" data-mplus="' + ee(id) + '" aria-label="添加子主题">＋</button>' : '';
    var html = '<div class="mmnodewrap' + (collapsed ? ' collapsed' : '') + '"' + (style ? ' style="' + style + '"' : '') + '>' +
      '<div class="mmnodebox">' + inner + fold + plus + '</div>';
    if(children.length && !collapsed){
      html += '<div class="mmkids">' + children.map(function(c, i){
        return mapNodeHtml(g, kids, c.id, depth + 1, depth === 0 ? i : branchIdx);
      }).join('') + '</div>';
    }
    html += '</div>';
    return html;
  }
  function outlineNodeHtml(g, kids, id, depth, branchIdx){
    var isRoot = (id === '');
    var node = null;
    if(!isRoot){
      node = mapFindNode(g, id);
      if(!node) return '';
    }
    var children = kids[id || ''] || [];
    var text = isRoot ? (g.rootText || g.title || g.bvid || '主题') : node.text;
    var collapsed = isRoot ? !!g.rootCollapsed : !!node.collapsed;
    var editing = (ST.mapEditId !== null && ST.mapEditId === id);
    var cls = 'olrow' + (isRoot ? ' root' : (' k-' + node.kind));
    if(ST.mapSel !== null && ST.mapSel === id) cls += ' sel';
    var revealed = isRoot || !ST.mapSelfTest || node.kind === 'chapter' || !!ST.mapRevealed[id];
    if(revealed) cls += ' reveal';
    var style = '';
    if(isRoot) style = '--txc:#eadfc8;';
    else if(depth === 1){
      var p = MAP_PALETTE[(branchIdx || 0) % MAP_PALETTE.length];
      style = '--txc:' + p.c + ';';
    }
    var chev = children.length
      ? '<button class="olchev" type="button" data-mfold="' + ee(id) + '" aria-label="折叠">' + (collapsed ? '▸' : '▾') + '</button>'
      : '<span class="olchev off" aria-hidden="true">▾</span>';
    var nodeImg2 = isRoot ? (g.rootImg || '') : (node.img || '');
    var lim = isRoot ? 40 : (node.kind === 'chapter' ? 40 : KEYWORD_MAX);
    var plus = (ST.mapSel !== null && ST.mapSel === id)
      ? '<button class="olplus" type="button" data-mplus="' + ee(id) + '" aria-label="添加子主题">＋</button>' : '';
    var content;
    if(editing){
      content = '<input class="oledit" type="text" maxlength="' + lim + '" value="' + ee(text) + '" data-editid="' + ee(id) + '" placeholder="输入文字" enterkeyhint="done" autocomplete="off" spellcheck="false">' + plus;
    } else {
      var emptyText2 = !String(text || '').trim();
      var imgsrc2 = nodeImg2 ? mapImgSrc(nodeImg2) : '';
      content = '<span class="oltext' + (emptyText2 ? ' ol-empty' : '') + '">' + ee(emptyText2 ? '输入文字' : text) + '</span>' + (imgsrc2 ? '<img class="olimg" src="' + ee(imgsrc2) + '" alt="" crossorigin="anonymous" loading="lazy">' : '') + plus;
    }
    var html = '<div class="olnode">' +
      '<div class="' + cls + '" data-mid="' + ee(id) + '"' + (style ? ' style="' + style + '"' : '') + '>' + chev +
      '<span class="oldot"></span>' + content + '</div>';
    if(children.length && !collapsed){
      html += '<div class="olkids">' + children.map(function(c, i){
        return outlineNodeHtml(g, kids, c.id, depth + 1, depth === 0 ? i : branchIdx);
      }).join('') + '</div>';
    }
    html += '</div>';
    return html;
  }
  function mapIcon(name){
    var p = '';
    if(name === 'add') p = '<circle cx="12" cy="12" r="8.5"/><path d="M12 8v8M8 12h8"/>';
    else if(name === 'sibling') p = '<path d="M4 7h16M4 17h16M12 4v16"/>';
    else if(name === 'indent') p = '<path d="M4 6v12M8 12h12M16 8l4 4-4 4"/>';
    else if(name === 'outdent') p = '<path d="M20 6v12M4 12h12M8 8l-4 4 4 4"/>';
    else if(name === 'img') p = '<rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="8.5" cy="10" r="1.5"/><path d="M4 17l5-4 4 3 3-2 4 3"/>';
    else if(name === 'imgdel') p = '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M8 9l8 6M16 9l-8 6"/>';
    else if(name === 'del') p = '<path d="M4 7h16M9 7V5h6v2M7 7l1 12h8l1-12"/>';
    else if(name === 'edit') p = '<path d="M4 20l4-1 10-10-3-3L5 16l-1 4zM14 6l3 3"/>';
    return '<svg class="mico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' + p + '</svg>';
  }
  function mapToolBtn(act, icon, label, cls, disabled, aria){
    return '<button type="button" data-mact="' + act + '"' + (cls ? ' class="' + cls + '"' : '') + (disabled ? ' disabled' : '') +
      ' aria-label="' + (aria || label) + '">' + mapIcon(icon) + '<span>' + label + '</span></button>';
  }
  function renderMapTools(g){
    var tools = Q('#biliMapTools'); if(!tools) return;
    var outline = (ST.mapMode === 'outline');
    var hint = '', acts = [];
    function add(act, icon, label, cls, disabled, aria){ acts.push(mapToolBtn(act, icon, label, cls, disabled, aria)); }
    if(ST.mapEditId !== null){
      hint = '输入文字，回车完成';
      if(ST.mapSel === '') add('add', 'add', '子主题', 'primary', false, '添加子主题');
      else{
        add('add', 'add', '子主题', 'primary', false, '添加子主题');
        add('after', 'sibling', '同级', '', false, '添加同级');
        if(outline){
          var en = mapFindNode(g, ST.mapSel);
          if(en){
            add('outdent', 'outdent', '取消缩进', '', !en.parent, '取消缩进');
            add('indent', 'indent', '缩进', '', !mapPrevSibling(g, en), '缩进');
          }
        }
      }
    } else if(ST.mapSelfTest){
      hint = '自测：点节点看答案。';
    } else if(ST.mapSel === null){
      hint = '点一下选中，点两下改字。';
    } else {
      var id = ST.mapSel, node = id === '' ? null : mapFindNode(g, id);
      if(id !== '' && !node){
        ST.mapSel = null; hint = '点一个节点选中。';
      } else {
        var isRoot = (id === '');
        add('add', 'add', '子主题', 'primary', false, '添加子主题');
        if(!isRoot){
          add('after', 'sibling', '同级', '', false, '添加同级');
          if(outline){
            add('outdent', 'outdent', '取消缩进', '', !node.parent, '取消缩进');
            add('indent', 'indent', '缩进', '', !mapPrevSibling(g, node), '缩进');
          }
        }
        add('img', 'img', '图片', '', false, '加图片');
        if(!isRoot) add('del', 'del', '删除', 'danger', false, '删除');
      }
    }
    var undoHtml = '';
    if(ST.mapUndo && ST.mapUndo.key === ST.mapKey){
      undoHtml = '<div class="mapundo"><span>已删除「' + ee(ST.mapUndo.text) + '」</span><button type="button" data-mapundo="1">撤回</button></div>';
    }
    tools.innerHTML = undoHtml + (hint ? '<div class="msel">' + hint + '</div>' : '') +
      (acts.length ? '<div class="mactions">' + acts.join('') + '</div>' : '');
  }
  function mapPrevSibling(g, node){
    if(!node) return null;
    var pid = node.parent || null;
    var sibs = g.items.filter(function(x){ return (x.parent || null) === pid; });
    var idx = sibs.indexOf(node);
    return idx > 0 ? sibs[idx - 1] : null;
  }
  function mapIndent(g, id){
    mapClearUndo();
    if(id === null || id === undefined) return;
    if(ST.mapEditId !== null) mapCommitEdit(true, true);
    var node = mapFindNode(g, id); if(!node) return;
    var prev = mapPrevSibling(g, node);
    if(!prev){ tip('前面没有同级节点，不能缩进'); return; }
    var idx = g.items.indexOf(node); if(idx < 0) return;
    g.items.splice(idx, 1);
    var lastChild = -1;
    for(var i = 0; i < g.items.length; i++){ if((g.items[i].parent || null) === prev.id) lastChild = i; }
    var at = lastChild >= 0 ? lastChild + 1 : Math.max(0, g.items.indexOf(prev) + 1);
    g.items.splice(at, 0, node);
    node.parent = prev.id;
    prev.collapsed = false;
    g.updatedAt = Date.now();
    saveNotes(); updateChrome();
    ST.mapSel = node.id;
    renderMapView(false);
    if(ST.view === 'play') renderVNotes();
  }
  function mapOutdent(g, id){
    mapClearUndo();
    if(id === null || id === undefined) return;
    if(ST.mapEditId !== null) mapCommitEdit(true, true);
    var node = mapFindNode(g, id); if(!node) return;
    if(!node.parent){ tip('已经是第一层，不能再取消缩进'); return; }
    var parent = mapFindNode(g, node.parent); if(!parent) return;
    var gp = parent.parent || null;
    var idx = g.items.indexOf(node); if(idx < 0) return;
    g.items.splice(idx, 1);
    var pidx = g.items.indexOf(parent);
    g.items.splice(pidx >= 0 ? pidx + 1 : g.items.length, 0, node);
    node.parent = gp;
    parent.collapsed = false;
    if(gp){ var gpNode = mapFindNode(g, gp); if(gpNode) gpNode.collapsed = false; }
    else g.rootCollapsed = false;
    g.updatedAt = Date.now();
    saveNotes(); updateChrome();
    ST.mapSel = node.id;
    renderMapView(false);
    if(ST.view === 'play') renderVNotes();
  }
  function mapInsertSibling(g, id, after){
    mapClearUndo();
    if(!id) return;
    var node = mapFindNode(g, id); if(!node) return;
    ensureMapForGroup(g);
    var parentId = node.parent || null;
    var parent = parentId ? mapFindNode(g, parentId) : null;
    var t = Number(node.t) >= 0 ? Number(node.t) : (parent && Number(parent.t) >= 0 ? Number(parent.t) : -1);
    var idx = g.items.indexOf(node);
    var item = { id:mapNextId(g), parent:parentId, text:'', kind:'node', t:t, at:Date.now() };
    if(idx < 0) g.items.push(item); else g.items.splice(after ? idx + 1 : idx, 0, item);
    if(parent) parent.collapsed = false; else g.rootCollapsed = false;
    g.updatedAt = Date.now();
    saveNotes(); updateChrome();
    ST.mapEditPrevSel = ST.mapSel;
    ST.mapSel = item.id;
    ST.mapEditId = item.id; ST.mapEditNew = true; ST.mapEditOrig = '';
    renderMapView(false);
    if(ST.view === 'play') renderVNotes();
  }
  var mapExporting = false;
  function canvasRoundRect(ctx, x, y, w, h, r){
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function wrapCanvasText(ctx, text, maxW){
    var out = [], line = '';
    text = String(text || '');
    for(var i = 0; i < text.length; i++){
      var ch = text.charAt(i);
      if(ch === '\n'){ out.push(line); line = ''; continue; }
      var test = line + ch;
      if(line && ctx.measureText(test).width > maxW){ out.push(line); line = ch; }
      else line = test;
    }
    if(line || !out.length) out.push(line);
    return out;
  }
  function mapWaitImages(stage){
    var imgs = [].slice.call(stage.querySelectorAll('img.mmimg'));
    if(!imgs.length) return Promise.resolve();
    return Promise.all(imgs.map(function(im){
      try{ im.loading = 'eager'; }catch(e){}
      if(im.complete) return Promise.resolve();
      return new Promise(function(res){
        var done = false;
        function fin(){ if(done) return; done = true; res(); }
        try{
          im.addEventListener('load', fin, {once:true});
          im.addEventListener('error', fin, {once:true});
        }catch(e){}
        setTimeout(fin, 3000);
      });
    }));
  }
  function mapDrawAndSave(g){
    var view = Q('#biliMapView'), stage = Q('#biliMapStage');
    if(!view || !stage || !ST.mapKey) return;
    if(ST.mapKey && !ST.notes[ST.mapKey]) return;
    var oldTransform = stage.style.transform;
    var hadSelftest = view.classList.contains('selftest');
    view.classList.remove('selftest');
    stage.style.transform = 'none';
    var sr = stage.getBoundingClientRect();
    var W = Math.max(1, stage.offsetWidth, stage.scrollWidth || 0), H = Math.max(1, stage.offsetHeight, stage.scrollHeight || 0);
    var nodes = [], byId = {};
    var nodeEls = stage.querySelectorAll('.mmnode');
    for(var i = 0; i < nodeEls.length; i++){
      var el = nodeEls[i];
      var r = el.getBoundingClientRect();
      var span = el.querySelector('.mnode-t');
      var tr = span ? span.getBoundingClientRect() : null;
      var cs = span ? getComputedStyle(span) : getComputedStyle(el);
      var branch = el.getAttribute('data-branch');
      var imgs = [], imgEls = el.querySelectorAll('img.mmimg');
      for(var j = 0; j < imgEls.length; j++){
        var im = imgEls[j]; if(!im.complete || !im.naturalWidth) continue;
        var ir = im.getBoundingClientRect();
        imgs.push({ el:im, x:ir.left - sr.left, y:ir.top - sr.top, w:ir.width, h:ir.height });
      }
      var nd = {
        x:r.left - sr.left, y:r.top - sr.top, w:r.width, h:r.height,
        root:el.classList.contains('root'), branch:branch === null || branch === '' ? -1 : Number(branch),
        text:span ? span.textContent : el.textContent,
        color:cs.color, font:cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily,
        fontSize:parseFloat(cs.fontSize) || 13.5,
        lineHeight:parseFloat(cs.lineHeight) || ((parseFloat(cs.fontSize) || 13.5) * 1.5),
        textX:tr ? tr.left - sr.left : (r.left - sr.left) + 13,
        textY:tr ? tr.top - sr.top : (r.top - sr.top) + 8,
        textW:tr ? tr.width : Math.max(20, r.width - 26),
        imgs:imgs
      };
      nodes.push(nd);
      byId[el.getAttribute('data-mid')] = nd;
    }
    var kids = mapChildren(g), edges = [];
    function walk(pid){
      var ch = kids[pid === null ? '' : pid] || [];
      ch.forEach(function(c){
        var ce = byId[c.id]; if(!ce) return;
        var pe = byId[pid === null ? '' : pid]; if(!pe) return;
        edges.push({ x1:pe.x + pe.w, y1:pe.y + pe.h / 2, x2:ce.x, y2:ce.y + ce.h / 2, branch:ce.branch });
        walk(c.id);
      });
    }
    walk(null);
    var maxDim = 4096;
    var k = Math.max(0.35, Math.min(2, maxDim / Math.max(W, H)));
    var cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.ceil(W * k)); cv.height = Math.max(1, Math.ceil(H * k));
    var ctx = cv.getContext('2d');
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.fillStyle = '#0b1017';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255,255,255,.03)';
    for(var gy = 16; gy < H; gy += 30){
      for(var gx = 16; gx < W; gx += 30){
        ctx.beginPath(); ctx.arc(gx, gy, 1, 0, Math.PI * 2); ctx.fill();
      }
    }
    edges.forEach(function(e){
      var mx = (e.x1 + e.x2) / 2;
      ctx.beginPath(); ctx.moveTo(e.x1, e.y1);
      ctx.bezierCurveTo(mx, e.y1, mx, e.y2, e.x2, e.y2);
      var p = e.branch >= 0 ? MAP_PALETTE[e.branch % MAP_PALETTE.length] : null;
      ctx.strokeStyle = p ? p.c : 'rgba(201,175,131,.55)';
      ctx.globalAlpha = p ? 0.85 : 0.8;
      ctx.lineWidth = 1.8; ctx.stroke();
      ctx.globalAlpha = 1;
    });
    nodes.forEach(function(n){
      var grd = ctx.createLinearGradient(0, n.y, 0, n.y + n.h);
      if(n.root){
        grd.addColorStop(0, 'rgba(201,175,131,.14)');
        grd.addColorStop(1, 'rgba(20,27,38,.96)');
      }else{
        grd.addColorStop(0, 'rgba(28,36,50,.94)');
        grd.addColorStop(1, 'rgba(18,25,36,.94)');
      }
      canvasRoundRect(ctx, n.x, n.y, n.w, n.h, 12);
      ctx.fillStyle = grd; ctx.fill();
      ctx.strokeStyle = n.root ? 'rgba(201,175,131,.45)' : 'rgba(255,255,255,.09)';
      ctx.lineWidth = 1; ctx.stroke();
      if(!n.root && n.branch >= 0){
        var p = MAP_PALETTE[n.branch % MAP_PALETTE.length] || MAP_PALETTE[0];
        ctx.fillStyle = p.bd || p.c;
        canvasRoundRect(ctx, n.x, n.y + 9, 2, Math.max(4, n.h - 18), 1);
        ctx.fill();
      }
      n.imgs.forEach(function(im){
        try{
          ctx.save();
          canvasRoundRect(ctx, im.x, im.y, im.w, im.h, 9);
          ctx.clip();
          ctx.drawImage(im.el, im.x, im.y, im.w, im.h);
          ctx.restore();
          ctx.save();
          canvasRoundRect(ctx, im.x, im.y, im.w, im.h, 9);
          ctx.strokeStyle = 'rgba(255,255,255,.08)'; ctx.lineWidth = 1; ctx.stroke();
          ctx.restore();
        }catch(e){}
      });
      ctx.save();
      ctx.font = n.font;
      ctx.fillStyle = n.color;
      ctx.textBaseline = 'top';
      var lines = wrapCanvasText(ctx, n.text, n.textW);
      for(var li = 0; li < lines.length; li++) ctx.fillText(lines[li], n.textX, n.textY + li * n.lineHeight);
      ctx.restore();
    });
    var dataUrl = '';
    try{ dataUrl = cv.toDataURL('image/png'); }catch(e){ dataUrl = ''; }
    stage.style.transform = oldTransform;
    if(hadSelftest) view.classList.add('selftest');
    if(!dataUrl){ tip('导出失败：生成图片出错'); return; }
    var base = String(g.rootText || g.title || '导图').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 40) || '导图';
    var fname = '导图_' + base + '.png';
    if(window.Bili && typeof window.Bili.saveImageData === 'function'){
      var rr = '';
      try{ rr = window.Bili.saveImageData(dataUrl, fname); }catch(e){ rr = 'err:' + ((e && e.message) || e); }
      if(rr && rr.indexOf('ok:') === 0) tip('已保存到相册：' + rr.slice(3));
      else tip('保存失败：' + String(rr || '').replace(/^err:/, ''));
    }else{
      try{
        var a = document.createElement('a');
        a.href = dataUrl; a.download = fname;
        document.body.appendChild(a); a.click();
        try{ a.remove(); }catch(e){}
        tip('已导出导图图片');
      }catch(e){ tip('导出失败：' + ((e && e.message) || e)); }
    }
  }
  function mapBgExportCleanup(oldMode){
    var v = Q('#biliMapView');
    if(v){ v.style.visibility = ''; v.style.pointerEvents = ''; }
    ST.mapMode = oldMode || 'mind';
    mapExporting = false;
  }
  function exportMapCard(key){
    if(mapExporting) return;
    var g = ST.notes[key]; if(!g) return;
    var view = Q('#biliMapView');
    if(view && !view.hidden) return;
    var oldMode = ST.mapMode;
    mapExporting = true;
    try{
      openMapEditor(key);
      ST.mapMode = 'mind';
      renderMapView(true);
      view = Q('#biliMapView');
      if(view){ view.style.visibility = 'hidden'; view.style.pointerEvents = 'none'; }
      tip('正在生成导图图片…');
    }catch(e){
      mapBgExportCleanup(oldMode);
      tip('导出失败：' + ((e && e.message) || e));
      return;
    }
    setTimeout(function(){
      var stage = Q('#biliMapStage');
      if(!stage || ST.mapKey !== key){
        mapBgExportCleanup(oldMode);
        closeMapView();
        return;
      }
      mapWaitImages(stage).then(function(){
        try{ mapDrawAndSave(ST.notes[key]); }
        catch(e){ tip('导出失败：' + ((e && e.message) || e)); }
        mapBgExportCleanup(oldMode);
        closeMapView();
      }, function(){
        mapBgExportCleanup(oldMode);
        tip('导出失败：图片还没加载好');
        closeMapView();
      });
    }, 80);
  }
  function mapFitStage(canvas){
    canvas = canvas || Q('#biliMapCanvas');
    var stage = Q('#biliMapStage');
    if(!canvas || !stage) return;
    stage.style.transform = 'none';
    var cw = canvas.clientWidth || 0, ch = canvas.clientHeight || 0;
    var sw = Math.max(stage.offsetWidth || 0, stage.scrollWidth || 0);
    var sh = Math.max(stage.offsetHeight || 0, stage.scrollHeight || 0);
    if(!cw || !ch || !sw || !sh) return;
    var z = Math.min(1, Math.max(0.08, Math.min((cw - 12) / sw, (ch - 12) / sh)));
    ST.mapZoom = z;
    ST.mapPanX = (cw - sw * z) / 2;
    ST.mapPanY = (ch - sh * z) / 2;
    applyMapTransform();
  }
  function applyMapTransform(){
    var stage = Q('#biliMapStage'); if(!stage) return;
    stage.style.transform = 'translate(' + Number(ST.mapPanX || 0).toFixed(1) + 'px,' + Number(ST.mapPanY || 0).toFixed(1) + 'px) scale(' + Number(ST.mapZoom || 1).toFixed(3) + ')';
    var hint = Q('#biliMapZoomHint');
    if(hint) hint.textContent = Math.round(Number(ST.mapZoom || 1) * 100) + '%';
  }
  function mapEnsureVisible(el){
    var canvas = Q('#biliMapCanvas');
    if(!canvas || !el || !el.getBoundingClientRect || !canvas.classList.contains('zoomcanvas')) return;
    var cr = canvas.getBoundingClientRect(), er = el.getBoundingClientRect();
    var m = 18, dx = 0, dy = 0;
    if(er.left < cr.left + m) dx = (cr.left + m) - er.left;
    else if(er.right > cr.right - m) dx = -((er.right) - (cr.right - m));
    if(er.top < cr.top + m) dy = (cr.top + m) - er.top;
    else if(er.bottom > cr.bottom - m) dy = -((er.bottom) - (cr.bottom - m));
    if(dx || dy){ ST.mapPanX += dx; ST.mapPanY += dy; applyMapTransform(); }
  }
  function drawMapLinks(){
    var stage = Q('#biliMapStage'), svg = Q('#biliMapLinks');
    if(!stage || !svg) return;
    var tree = stage.querySelector('.mmtree'); if(!tree) return;
    var g = ST.mapKey ? ST.notes[ST.mapKey] : null; if(!g) return;
    var prev = stage.style.transform;
    stage.style.transform = 'none';
    var sr = stage.getBoundingClientRect();
    var nodes = {};
    var buttons = tree.querySelectorAll('.mmnode');
    for(var i = 0; i < buttons.length; i++){
      var el = buttons[i];
      if(el.hasAttribute('data-mid')) nodes[el.getAttribute('data-mid')] = el;
    }
    var edits = tree.querySelectorAll('.mmedit');
    for(var ei = 0; ei < edits.length; ei++){
      var ein = edits[ei];
      if(ein.hasAttribute('data-editid')) nodes[ein.getAttribute('data-editid')] = ein;
    }
    var W = Math.max(stage.offsetWidth || 0, stage.scrollWidth || 0), H = Math.max(stage.offsetHeight || 0, stage.scrollHeight || 0);
    svg.setAttribute('width', W); svg.setAttribute('height', H);
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    var kids = mapChildren(g), out = [];
    function link(pid, cid){
      var pe = nodes[pid === null ? '' : pid], ce = nodes[cid];
      if(!pe || !ce) return;
      var pr = pe.getBoundingClientRect(), cr = ce.getBoundingClientRect();
      var x1 = pr.right - sr.left, y1 = pr.top - sr.top + pr.height / 2;
      var x2 = cr.left - sr.left, y2 = cr.top - sr.top + cr.height / 2;
      var mx = (x1 + x2) / 2;
      var color = 'rgba(255,255,255,.13)';
      var bi = ce.getAttribute('data-branch');
      if(bi !== null && bi !== ''){
        var p = MAP_PALETTE[Number(bi) % MAP_PALETTE.length];
        if(p) color = p.c;
      }
      out.push('<path d="M' + x1.toFixed(1) + ' ' + y1.toFixed(1) + ' C' + mx.toFixed(1) + ' ' + y1.toFixed(1) + ',' + mx.toFixed(1) + ' ' + y2.toFixed(1) + ',' + x2.toFixed(1) + ' ' + y2.toFixed(1) + '" fill="none" stroke="' + color + '" stroke-opacity=".85" stroke-width="1.8" stroke-linecap="round"/>');
    }
    function walk(pid){
      var ch = kids[pid === null ? '' : pid] || [];
      ch.forEach(function(c){
        var ce = nodes[c.id]; if(!ce) return;
        link(pid, c.id);
        walk(c.id);
      });
    }
    walk(null);
    svg.innerHTML = out.join('');
    stage.style.transform = prev;
  }
  function mapToggleMode(){
    var view = Q('#biliMapView'); if(!view || view.hidden) return;
    var vmb = Q('#biliMapViewMode');
    var cur = '';
    try{ cur = vmb ? String(vmb.getAttribute('data-mode') || '') : ''; }catch(e){}
    if(cur !== 'outline' && cur !== 'mind'){
      cur = document.querySelector('#biliMapCanvas .oltree') ? 'outline' : 'mind';
    }
    if(ST.mapEditId !== null) mapCommitEdit(true, true);
    ST.mapMode = (cur === 'outline') ? 'mind' : 'outline';
    renderMapView(true);
  }
  function renderMapView(resetScroll){
    var view = Q('#biliMapView'); if(!view) return;
    var key = ST.mapKey, g = key ? ST.notes[key] : null;
    if(!g){ view.hidden = true; return; }
    ensureMapForGroup(g);
    var canvas = Q('#biliMapCanvas'); if(!canvas) return;
    var kids = mapChildren(g);
    var mode = ST.mapMode === 'outline' ? 'outline' : 'mind';
    if(mode === 'mind'){
      canvas.classList.add('zoomcanvas');
      canvas.innerHTML = '<div class="mapstage" id="biliMapStage"><svg class="mmlinks" id="biliMapLinks"></svg><div class="mmtree">' +
        mapNodeHtml(g, kids, '', 0, 0) + '</div></div>' +
        '<button class="bili-mapzoom" id="biliMapZoomHint" type="button" title="点一下适应屏幕">100%</button>';
    } else {
      canvas.classList.remove('zoomcanvas');
      canvas.innerHTML = '<div class="oltree">' + outlineNodeHtml(g, kids, '', 0, 0) + '</div>';
      mapGesture.pointers = {}; mapGesture.active = false; mapGesture.moved = false;
    }
    var title = Q('#biliMapTitle');
    if(title) title.textContent = (g.rootText || g.title || g.bvid) + (g.part ? ' · ' + g.part : '');
    view.classList.toggle('selftest', !!ST.mapSelfTest);
    var sb = Q('#biliMapSelftest');
    if(sb){ sb.textContent = ST.mapSelfTest ? '退出自测' : '自测'; sb.classList.toggle('on', !!ST.mapSelfTest); }
    var vmb = Q('#biliMapViewMode');
    if(vmb){ vmb.textContent = (mode === 'outline') ? '导图' : '大纲'; vmb.setAttribute('data-mode', mode); }
    renderMapTools(g);
    if(mode === 'mind'){
      drawMapLinks();
      if(resetScroll){
        ST.mapZoom = 1; ST.mapPanX = 0; ST.mapPanY = 0;
        mapFitStage(canvas);
      } else {
        applyMapTransform();
        try{
          var target = null;
          if(ST.mapEditId !== null) target = canvas.querySelector('.mmedit');
          else if(ST.mapSel !== null) target = canvas.querySelector('.mmnode.sel');
          if(target) mapEnsureVisible(target);
        }catch(e){}
      }
    } else {
      var sl = canvas.scrollLeft, st = canvas.scrollTop;
      if(resetScroll){ canvas.scrollLeft = 0; canvas.scrollTop = 0; }
      else { canvas.scrollLeft = sl; canvas.scrollTop = st; }
      try{
        if(ST.mapSel !== null && !resetScroll){
          var selEl = canvas.querySelector('.sel');
          if(selEl && selEl.scrollIntoView) selEl.scrollIntoView({block:'nearest', inline:'nearest'});
        }
      }catch(e){}
    }
    if(ST.mapEditId !== null){
      var ein = canvas.querySelector('.mmedit, .oledit');
      if(ein){
        if(mode !== 'mind'){
          try{ if(ein.scrollIntoView) ein.scrollIntoView({block:'nearest', inline:'nearest'}); }catch(e){}
        }
        try{ ein.focus(); if(ein.setSelectionRange) ein.setSelectionRange(ein.value.length, ein.value.length); }catch(e){}
      }
    }
  }
  function openMapEditor(key){
    var g = key ? ST.notes[key] : null; if(!g) return;
    try{ if(typeof closeFsNote === 'function') closeFsNote(true); }catch(e){}
    if(ST.fs) exitFs();
    mapHideImageSheet();
    if(!g.mapOpened){ g.mapOpened = true; g.updatedAt = Date.now(); saveNotes(); updateChrome(); }
    ST.mapKey = key; ST.mapSel = ''; ST.mapSelfTest = false; ST.mapRevealed = {};
    ST.mapEditId = null; ST.mapEditNew = false; ST.mapEditOrig = ''; ST.mapEditPrevSel = null;
    ST.mapZoom = 1; ST.mapPanX = 0; ST.mapPanY = 0; ST.mapSwallowClick = false;
    ST.mapLastTapId = null; ST.mapLastTapAt = 0;
    mapClearUndo();
    mapGesture.pointers = {}; mapGesture.active = false; mapGesture.moved = false;
    ensureMapForGroup(g);
    var view = Q('#biliMapView'); if(view) view.hidden = false;
    renderMapView(true);
    if(!Array.isArray(g.chapters)) ensureGroupChapters(g);
  }
  function closeMapView(){
    mapHideImageSheet();
    var view = Q('#biliMapView'); if(view) view.hidden = true;
    ST.mapKey = null; ST.mapSel = null; ST.mapSelfTest = false; ST.mapRevealed = {};
    ST.mapEditId = null; ST.mapEditNew = false; ST.mapEditOrig = ''; ST.mapEditPrevSel = null;
    ST.mapSwallowClick = false; ST.mapLastTapId = null; ST.mapLastTapAt = 0;
    mapClearUndo();
    mapGesture.pointers = {}; mapGesture.active = false; mapGesture.moved = false;
    if(ST.view === 'play') renderVNotes();
    if(ST.view === 'main' && ST.tab === 'notes') renderNotes();
  }
  function mapToggleFold(g, id){
    if(id === '') g.rootCollapsed = !g.rootCollapsed;
    else { var n = mapFindNode(g, id); if(!n) return; n.collapsed = !n.collapsed; }
    g.updatedAt = Date.now(); saveNotes(); renderMapView(false);
  }
  function mapAddChild(g, parentId){
    mapClearUndo();
    var parent = parentId ? mapFindNode(g, parentId) : null;
    if(parentId && !parent) return;
    ensureMapForGroup(g);
    var item = { id:mapNextId(g), parent:parent ? parent.id : null, text:'', kind:'node', t:(parent && Number(parent.t) >= 0) ? Number(parent.t) : -1, at:Date.now() };
    g.items.push(item);
    if(parent) parent.collapsed = false; else g.rootCollapsed = false;
    g.updatedAt = Date.now();
    saveNotes(); updateChrome();
    ST.mapEditPrevSel = ST.mapSel;
    ST.mapSel = item.id;
    ST.mapEditId = item.id; ST.mapEditNew = true; ST.mapEditOrig = '';
    renderMapView(false);
    if(ST.view === 'play') renderVNotes();
  }
  function mapEditNode(g, id){
    var node = id === '' ? null : mapFindNode(g, id);
    if(id !== '' && !node) return;
    ST.mapSel = id;
    ST.mapEditPrevSel = id;
    ST.mapEditId = id;
    ST.mapEditNew = false;
    ST.mapEditOrig = (id === '') ? (g.rootText || g.title || g.bvid || '') : (node.text || '');
    renderMapView(false);
  }
  function mapEditInputFor(id){
    var act = document.activeElement;
    if(act && act.classList && (act.classList.contains('mmedit') || act.classList.contains('oledit')) && act.getAttribute('data-editid') === id) return act;
    var list = document.querySelectorAll('#biliMapCanvas .mmedit, #biliMapCanvas .oledit');
    for(var i = 0; i < list.length; i++){
      if(list[i].getAttribute('data-editid') === id) return list[i];
    }
    return null;
  }
  function mapCommitEdit(ok, noRender, inputEl){
    if(ST.mapEditId === null) return;
    var g = ST.mapKey ? ST.notes[ST.mapKey] : null;
    var id = ST.mapEditId, orig = ST.mapEditOrig || '';
    if(inputEl && inputEl.getAttribute('data-editid') !== id) return;
    var inp = inputEl || mapEditInputFor(id);
    var val = inp ? String(inp.value || '') : '';
    ST.mapEditId = null; ST.mapEditNew = false; ST.mapEditOrig = ''; ST.mapEditPrevSel = null;
    if(!g){ if(!noRender) renderMapView(false); return; }
    val = val.replace(/\s+/g, ' ').trim();
    function finish(sel){
      if(sel !== undefined) ST.mapSel = sel;
      g.updatedAt = Date.now();
      saveNotes(); updateChrome();
      if(noRender) return;
      renderMapView(false);
      if(ST.view === 'play') renderVNotes();
    }
    if(!ok){ finish(id); return; }
    if(id === ''){
      g.rootText = (val || orig).slice(0, 40);
      finish('');
      return;
    }
    var node = mapFindNode(g, id);
    if(!node){ finish(null); return; }
    var lim = node.kind === 'chapter' ? 40 : KEYWORD_MAX;
    if(val.length > lim) val = val.slice(0, lim);
    node.text = val;
    finish(id);
  }
  function mapGestureZoom(z){
    return Math.max(0.08, Math.min(3, z));
  }
  function mapPointerStart(ev){
    ST.mapSwallowClick = false;
    var canvas = Q('#biliMapCanvas');
    if(!canvas || !canvas.classList.contains('zoomcanvas')) return;
    var view = Q('#biliMapView'); if(view && view.hidden) return;
    if(ST.mapEditId !== null) return;
    var t = ev.target;
    if(t && t.closest && (t.closest('input, textarea') || t.closest('.bili-mapzoom'))) return;
    mapGesture.pointers[ev.pointerId] = { x:ev.clientX, y:ev.clientY };
    var ids = Object.keys(mapGesture.pointers);
    if(ids.length === 1){
      mapGesture.active = true;
      mapGesture.moved = false;
      mapGesture.startX = ev.clientX; mapGesture.startY = ev.clientY;
      mapGesture.lastX = ev.clientX; mapGesture.lastY = ev.clientY;
    } else if(ids.length === 2){
      mapGesture.active = true;
      mapGesture.moved = true;
      var a = mapGesture.pointers[ids[0]], b = mapGesture.pointers[ids[1]];
      var cr = canvas.getBoundingClientRect();
      mapGesture.startDist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      mapGesture.startZoom = ST.mapZoom;
      mapGesture.startMidX = (a.x + b.x) / 2;
      mapGesture.startMidY = (a.y + b.y) / 2;
      mapGesture.startStageX = (mapGesture.startMidX - cr.left - ST.mapPanX) / ST.mapZoom;
      mapGesture.startStageY = (mapGesture.startMidY - cr.top - ST.mapPanY) / ST.mapZoom;
    }
  }
  function mapPointerMove(ev){
    var canvas = Q('#biliMapCanvas');
    if(!canvas || !canvas.classList.contains('zoomcanvas')) return;
    var p = mapGesture.pointers[ev.pointerId]; if(!p) return;
    p.x = ev.clientX; p.y = ev.clientY;
    var ids = Object.keys(mapGesture.pointers);
    if(ids.length === 2 && mapGesture.moved){
      var a = mapGesture.pointers[ids[0]], b = mapGesture.pointers[ids[1]];
      var dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      var z = mapGestureZoom(mapGesture.startZoom * dist / mapGesture.startDist);
      var midX = (a.x + b.x) / 2, midY = (a.y + b.y) / 2;
      var cr = canvas.getBoundingClientRect();
      ST.mapZoom = z;
      ST.mapPanX = midX - cr.left - mapGesture.startStageX * z;
      ST.mapPanY = midY - cr.top - mapGesture.startStageY * z;
      applyMapTransform();
      ST.mapSwallowClick = true;
      if(ev.cancelable) ev.preventDefault();
      return;
    }
    if(ids.length === 1 && mapGesture.active){
      if(!mapGesture.moved && Math.hypot(p.x - mapGesture.startX, p.y - mapGesture.startY) > 8) mapGesture.moved = true;
      if(mapGesture.moved){
        ST.mapPanX += p.x - mapGesture.lastX;
        ST.mapPanY += p.y - mapGesture.lastY;
        applyMapTransform();
        ST.mapSwallowClick = true;
        if(ev.cancelable) ev.preventDefault();
      }
      mapGesture.lastX = p.x; mapGesture.lastY = p.y;
    }
  }
  function mapPointerEnd(ev){
    if(!mapGesture.pointers[ev.pointerId]) return;
    delete mapGesture.pointers[ev.pointerId];
    var ids = Object.keys(mapGesture.pointers);
    if(ids.length === 1){
      var p = mapGesture.pointers[ids[0]];
      mapGesture.active = true;
      mapGesture.moved = true;
      mapGesture.lastX = p.x; mapGesture.lastY = p.y;
    } else if(ids.length === 0){
      var wasMoved = mapGesture.moved;
      mapGesture.active = false;
      mapGesture.moved = false;
      if(wasMoved){
        ST.mapSwallowClick = true;
        setTimeout(function(){
          if(ST.mapEditId === null && !mapGesture.active && document.querySelector('#biliMapCanvas .mmedit, #biliMapCanvas .oledit'))
            renderMapView(false);
        }, 0);
      }
    }
  }
  function mapSwallowClick(ev){
    if(ST.mapSwallowClick){ ev.preventDefault(); ev.stopPropagation(); }
  }
  function mapWheel(ev){
    var canvas = Q('#biliMapCanvas');
    if(!canvas || !canvas.classList.contains('zoomcanvas')) return;
    if(ST.mapEditId !== null) return;
    ev.preventDefault();
    var factor = Math.exp(-ev.deltaY * 0.0012);
    var z = mapGestureZoom(ST.mapZoom * factor);
    var cr = canvas.getBoundingClientRect();
    var mx = ev.clientX - cr.left, my = ev.clientY - cr.top;
    var sx = (mx - ST.mapPanX) / ST.mapZoom;
    var sy = (my - ST.mapPanY) / ST.mapZoom;
    ST.mapZoom = z;
    ST.mapPanX = mx - sx * z;
    ST.mapPanY = my - sy * z;
    applyMapTransform();
  }
  function mapPointerDown(ev){
    if(ST.mapEditId === null) return;
    var t = ev.target; if(!t || !t.closest) return;
    if(t.closest('input, textarea')) return;
    if(t.closest('[data-mid]') || t.closest('[data-mplus]') || t.closest('[data-mfold]') || t.closest('#biliMapTools [data-mact]') || t.closest('#biliMapTools [data-mapundo]')){
      mapCommitEdit(true, true);
      setTimeout(function(){
        if(ST.mapEditId === null && document.querySelector('#biliMapCanvas .mmedit, #biliMapCanvas .oledit'))
          renderMapView(false);
      }, 350);
    }
  }
  function mapEditKey(ev){
    var t = ev.target;
    if(!t || !t.classList || !(t.classList.contains('mmedit') || t.classList.contains('oledit'))) return;
    if(ev.isComposing || ev.keyCode === 229) return;
    if(t.getAttribute('data-editid') !== ST.mapEditId) return;
    if(ev.key === 'Enter'){ ev.preventDefault(); mapCommitEdit(true, false, t); }
    else if(ev.key === 'Escape'){ ev.preventDefault(); mapCommitEdit(false, false, t); }
  }
  function mapEditBlur(ev){
    var t = ev.target;
    if(!t || !t.classList || !(t.classList.contains('mmedit') || t.classList.contains('oledit'))) return;
    if(ST.mapEditId === null || t.getAttribute('data-editid') !== ST.mapEditId) return;
    mapCommitEdit(true, false, t);
  }
  function mapClearUndo(){
    if(ST.mapUndoTimer){ clearTimeout(ST.mapUndoTimer); ST.mapUndoTimer = null; }
    ST.mapUndo = null;
  }
  function mapSetUndo(g, n, idx, childIds, parent){
    if(ST.mapUndoTimer){ clearTimeout(ST.mapUndoTimer); ST.mapUndoTimer = null; }
    ST.mapUndo = { key:ST.mapKey, node:n, idx:idx, childIds:childIds || [], parent:parent || null, text:n.text || '输入文字' };
    ST.mapUndoTimer = setTimeout(function(){
      ST.mapUndoTimer = null; ST.mapUndo = null;
      if(ST.mapKey){
        var gg = ST.notes[ST.mapKey];
        if(gg) renderMapTools(gg);
      }
    }, 8000);
  }
  function mapUndoDelete(g){
    var u = ST.mapUndo;
    if(!u || !g || u.key !== ST.mapKey) return;
    mapClearUndo();
    var n = u.node; if(!n || mapFindNode(g, n.id)) return;
    (u.childIds || []).forEach(function(cid){ var c = mapFindNode(g, cid); if(c) c.parent = n.id; });
    n.parent = u.parent || null;
    var at = Math.min(Math.max(0, Number(u.idx) || 0), g.items.length);
    g.items.splice(at, 0, n);
    if(n.parent){ var p = mapFindNode(g, n.parent); if(p) p.collapsed = false; }
    else g.rootCollapsed = false;
    g.updatedAt = Date.now();
    saveNotes(); updateChrome();
    ST.mapSel = n.id;
    renderMapView(false);
    if(ST.view === 'play') renderVNotes();
  }
  function mapDeleteNode(g, id){
    if(id === '') return;
    var n = mapFindNode(g, id); if(!n) return;
    var idx = g.items.indexOf(n);
    var parentBefore = n.parent || null;
    var childIds = g.items.filter(function(x){ return x.parent === id; }).map(function(x){ return x.id; });
    g.items.forEach(function(x){ if(x.parent === id) x.parent = parentBefore; });
    g.items = g.items.filter(function(x){ return x.id !== id; });
    if(ST.mapSel === id) ST.mapSel = parentBefore || '';
    g.updatedAt = Date.now(); saveNotes(); updateChrome();
    mapClearUndo();
    mapSetUndo(g, n, idx, childIds, parentBefore);
    renderMapView(false);
    if(ST.view === 'play') renderVNotes();
  }
  function mapIsNodeTapTarget(t){
    if(!t || !t.closest) return false;
    if(t.closest('input, textarea')) return false;
    if(t.closest('[data-mplus],[data-mfold],[data-mact],[data-imgact]')) return false;
    if(t.closest('.mmnode')) return true;
    var row = t.closest('.olrow[data-mid]');
    if(row){
      if(t.closest('button')) return false;
      return true;
    }
    return false;
  }
  function mapClick(ev){
    var t = ev.target; if(!t || !t.closest) return;
    var view = Q('#biliMapView'); if(!view || view.hidden) return;
    ev.stopPropagation();
    if(t.closest('input, textarea')) return;
    if(t.closest('[data-mapundo]')){
      var ug = ST.notes[ST.mapKey];
      if(ug) mapUndoDelete(ug);
      return;
    }
    var ias = t.closest('[data-imgact]');
    if(ias){
      var ia = ias.getAttribute('data-imgact');
      if(ia === 'cancel') mapHideImageSheet();
      else if(ia === 'remove'){
        var imgG = ST.notes[ST.mapKey], imgId = ST.mapImgFor;
        mapHideImageSheet();
        if(imgG && imgId !== null && imgId !== undefined) mapRemoveImage(imgG, imgId);
      }
      else mapPickImage(ia);
      return;
    }
    if(t.closest('#biliMapImgSheet')){ mapHideImageSheet(); return; }
    if(t.closest('#biliMapZoomHint')){ mapFitStage(Q('#biliMapCanvas')); return; }
    if(!mapIsNodeTapTarget(t)){ ST.mapLastTapId = null; ST.mapLastTapAt = 0; }
    var g = ST.mapKey ? ST.notes[ST.mapKey] : null; if(!g) return;
    if(t.closest('#biliMapBack')){ closeMapView(); return; }
    if(t.closest('#biliMapSelftest')){
      ST.mapSelfTest = !ST.mapSelfTest; ST.mapRevealed = {};
      if(ST.mapSelfTest) ST.mapSel = null;
      renderMapView(false);
      return;
    }
    var mf = t.closest('[data-mfold]');
    if(mf){ mapToggleFold(g, mf.getAttribute('data-mfold') || ''); return; }
    var mpl = t.closest('[data-mplus]');
    if(mpl){ mapAddChild(g, mpl.getAttribute('data-mplus') || ''); return; }
    var mid = t.closest('[data-mid]');
    if(mid){
      var id = mid.getAttribute('data-mid') || '';
      if(ST.mapSelfTest){
        var nd = id === '' ? null : mapFindNode(g, id);
        if(nd && nd.kind !== 'chapter'){
          if(ST.mapRevealed[id]) delete ST.mapRevealed[id]; else ST.mapRevealed[id] = true;
          mid.classList.toggle('reveal');
        }
        ST.mapLastTapId = null; ST.mapLastTapAt = 0;
        return;
      }
      var nowTap = Date.now();
      if(ST.mapLastTapId === id && nowTap - (ST.mapLastTapAt || 0) < 380){
        ST.mapLastTapId = null; ST.mapLastTapAt = 0;
        mapEditNode(g, id);
        return;
      }
      ST.mapLastTapId = id; ST.mapLastTapAt = nowTap;
      ST.mapSel = id;
      renderMapView(false);
      return;
    }
    var act = t.closest('[data-mact]');
    if(act){
      if(ST.mapSel === null) return;
      var actName = act.getAttribute('data-mact');
      if(actName === 'add') mapAddChild(g, ST.mapSel === '' ? '' : ST.mapSel);
      else if(actName === 'before') mapInsertSibling(g, ST.mapSel, false);
      else if(actName === 'after') mapInsertSibling(g, ST.mapSel, true);
      else if(actName === 'img') mapShowImageSheet(ST.mapSel === '' ? '' : ST.mapSel);
      else if(actName === 'imgdel') mapRemoveImage(g, ST.mapSel === '' ? '' : ST.mapSel);
      else if(actName === 'indent') mapIndent(g, ST.mapSel);
      else if(actName === 'outdent') mapOutdent(g, ST.mapSel);
      else if(actName === 'edit') mapEditNode(g, ST.mapSel === '' ? '' : ST.mapSel);
      else if(actName === 'del') mapDeleteNode(g, ST.mapSel === '' ? '' : ST.mapSel);
      return;
    }
    if(t.closest('#biliMapCanvas')){ ST.mapSel = null; renderMapView(false); }
  }

  /* ---------------- 文件与复制 ---------------- */
  function safeName(s){
    s = String(s || '文字稿').replace(/[\\/:*?"<>|\r\n]+/g, '_').trim();
    if(!s) s = '文字稿';
    var m = s.match(/\.(txt|srt|md|vtt)$/i), ext = '';
    if(m){ ext = m[0]; s = s.slice(0, -ext.length); }
    if(s.length > 64) s = s.slice(0, 64);
    return s + ext;
  }
  function saveTextFile(name, text){
    name = safeName(name);
    try{
      if(window.Bili && typeof window.Bili.saveText === 'function'){
        var r = window.Bili.saveText(name, text);
        if(r && r.indexOf('ok:') === 0){ tip('已保存到手机「下载 / 学习教练」：' + r.slice(3)); return true; }
        tip('保存失败：' + String(r || '').replace(/^err:/, ''));
        return false;
      }
      var blob = new Blob([text], { type:'text/plain;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name;
      document.body.appendChild(a); a.click();
      setTimeout(function(){ try{ URL.revokeObjectURL(a.href); a.remove(); }catch(e){} }, 800);
      tip('已开始下载，保存到浏览器的下载目录：' + name);
      return true;
    }catch(e){ tip('保存失败：' + (e.message || e)); return false; }
  }
  function copyText(text, opts){
    opts = opts || {};
    text = String(text == null ? '' : text);
    function done(ok){
      if(typeof opts.after === 'function'){ opts.after(ok); return; }
      if(!opts.silent) tip(ok ? '已复制' : '复制失败，请长按选择文字');
    }
    function fallback(){
      try{
        var ta = document.createElement('textarea');
        ta.value = text; ta.style.position='fixed'; ta.style.left='-9999px'; ta.style.top='0';
        document.body.appendChild(ta); ta.focus(); ta.select();
        var ok = false; try{ ok = document.execCommand('copy'); }catch(e){}
        ta.remove(); done(ok);
      }catch(e){ done(false); }
    }
    if(navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(text).then(function(){ done(true); }, fallback);
    }else fallback();
  }

  /* ---------------- 弹层 ---------------- */
  function stopQr(){
    ST.qrToken++;
    if(ST.qrTimer){ clearTimeout(ST.qrTimer); ST.qrTimer = null; }
  }
  function openModal(html, cls){
    stopQr();
    stopFlash();
    if(ST.authorView) ST.authorView.colsModalOpen = false;
    var card = Q('#biliModalCard'); if(!card) return;
    card.innerHTML = html;
    card.scrollTop = 0;
    Q('#biliModal').className = 'bili-modal' + (cls ? ' ' + cls : '');
    Q('#biliModal').hidden = false;
    ST.modalOpen = true;
  }
  function resetAiState(){
    ST.aiSeq++; ST.aiBusy = false; ST.aiResults = []; ST.aiQuery = '';
    var b = Q('[data-aifind]'); if(b){ b.disabled = false; b.textContent = 'AI 找'; }
    var box = Q('#biliAiBox'); if(box){ box.hidden = true; box.innerHTML = ''; }
  }
  function closeModal(){
    stopQr();
    stopFlash();
    ST.batchSeq++;
    resetAiState();
    Q('#biliModal').hidden = true;
    Q('#biliModal').className = 'bili-modal';
    ST.modalOpen = false;
    ST.subSeq++;
    ST.afterLogin = null;
    ST.tracks = null; ST.sub = null; ST.subLang = 0; ST.subQuery = '';
    if(ST.authorView) ST.authorView.colsModalOpen = false;
  }
  function stopFlash(){
    if(ST.flashTimer){ clearInterval(ST.flashTimer); ST.flashTimer = null; }
  }
  function isUniMode(){ try{ return (typeof MODE !== 'undefined' && MODE === 'uni'); }catch(e){ return false; } }
  function todayStr(){
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function netGuideBody(){
    if(isUniMode()){
      return '<p><b>先换脑子：</b>大学不是高中的延续。很多考试是过关性而不是选拔性；先抓住核心、达到要求，不用每个细节都面面俱到。大学也比的不只是分数，还有项目、比赛、实习、作品和主动选择。</p>' +
        '<p><b>信息搜集：</b>每门课先找往年真题（学长学姐、群、论坛、GitHub 等）；这是大学期末最重要的信息。</p>' +
        '<p><b>去魅 + 关键词笔记：</b>拿到真题后先快速过教材/PPT；陌生内容太多，再找速成课。用速成课快速建立整体框架；看课时只记几个字的关键词，看完只看关键词回忆，再把关键词按章节和自己的结构整理成导图。</p>' +
        '<p><b>刷题反馈：</b>从最近年份的真题开始做；不会的按 A4 索引回教材。考前带上最近两年的错题记录和这张 A4；高数、大物这类基础课尤其适用。</p>' +
        '<p><b>网课是工具：</b>速成课用来补基础、建框架、查卡点，不是让你从头被动听到尾。看完一段就回去做题；听完记得闪回。</p>' +
        '<p><b>时间与主动：</b>大学时间自由但任务杂；自己定目标，主动找项目、比赛、实习、社交；别用“我很忙/我在学习”把时间填满，也别用学习逃避尝试。</p>' +
        '<p><b>听完后：</b>合上视频，只看关键词闪回 2 分钟；写作业前先闪回，写题前先在大脑中理清知识点、组合和逻辑框架再动笔。卡住了再查课或按笔记里的时间点回教材。</p>';
    }
    return '<p><b>先确认：</b>看学习视频就是上课，不是放松。坐直、暂停推敲；别躺着刷，别用“看过了”骗自己。</p>' +
      '<p><b>只记关键词：</b>看课时只记几个字，不抄句子。看完合上视频，只看关键词回忆；再把关键词按章节和自己的结构整理成导图，导图里只放关键词，不写详细解释。</p>' +
      '<p><b>收获比收获感重要：</b>分清故事/情绪和干货。干货要在下一分钟就用，别想着“以后再看”；别跳过论证过程，直接要步骤没用。</p>' +
      '<p><b>想多看几遍就下载：</b>把视频存到手机反复看；下载不是收藏，是为了回来推敲和回忆。</p>' +
      '<p><b>别只靠网课：</b>网课老师给不了一对一反馈。把不懂的记下来，去问学校老师；听完做题验证，再拿结果去问建议。</p>' +
      '<p><b>少而专：</b>选一条主线，别同时囤很多课、听很多互相冲突的版本；听课时专注，别边吃边刷。</p>' +
      '<p><b>先做题，再查课：</b>学科网课不是连续剧，别从头顺着听；把它当字典查。先看书或刷题，哪里卡住就跳到对应片段；暂停、回退要比倍速用得多；看懂那一段马上回去做题，别一路听到下一章。</p>' +
      '<p><b>听完后：</b>合上视频，用 2 分钟只看关键词闪回，然后去做题。闪回不是复盘，不带情绪、不判断对错；想不起来的地方，就是没连上的地方。</p>' +
      '<p><b>写作业前：</b>先闪回一遍再动笔。写题前先在大脑中理清题目涉及的知识点、交叉组合、搭出逻辑框架，再开始算；写出来不是目的，吸收知识点和技巧才是。</p>';
  }
  function netGuideNote(){
    return isUniMode()
      ? '速成课只是帮你速通不感兴趣但必修的课；把时间留给真正想学的东西。'
      : '网课只是自学的一步；盲目自学有时会带来偏差，别把自己关在网课里。';
  }
  function showNetGuide(title){
    openModal('<div class="bili-mhd"><div class="bili-mt">' + ee(title || (isUniMode() ? '大学怎么听网课' : '怎么听网课')) + '</div>' +
      '<button class="bili-mx" data-mx="1" type="button">✕</button></div>' +
      '<div class="bili-mbody">' + netGuideBody() + '</div>' +
      '<div class="bili-loginNote">' + netGuideNote() + '</div>' +
      '<div class="bili-mbtns"><button class="bili-mbtn primary" type="button" data-mx="1">知道了</button></div>');
  }
  function maybeShowNetGuide(){
    var day = (isUniMode() ? 'uni' : 'hs') + '|' + todayStr();
    try{
      if(localStorage.getItem(KEYS.netday) === day) return;
      localStorage.setItem(KEYS.netday, day);
    }catch(e){ return; }
    showNetGuide(isUniMode() ? '大学怎么听网课' : '听网课之前');
  }
  function flashTimeText(sec){
    var s = Math.max(0, Math.ceil(Number(sec) || 0));
    var m = Math.floor(s / 60), r = s % 60;
    return String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
  }
  function flashKeywords(){
    if(!ST.video || !ST.video.cid) return [];
    var g = ST.notes[groupKey(ST.video.bvid, ST.video.cid)];
    return (g && g.items) ? g.items : [];
  }
  function openFlashbackModal(){
    if(!ST.video) return;
    var vd = videoEl(); if(vd && !vd.paused){ try{ vd.pause(); }catch(e){} }
    var title = ST.video.title || ST.video.bvid;
    var kws = flashKeywords();
    var kwHTML = '';
    if(kws.length){
      kwHTML = '<div class="bili-recallkw">' +
        '<div class="bili-rowlabel">只看关键词</div>' +
        '<div class="bili-kwchips">' + kws.map(function(it){ return '<span class="bili-kwchip">' + ee(it.text) + '</span>'; }).join('') + '</div>' +
        '<div class="bili-recallhint">先不看视频和导图。想不起来的地方，就是没连上的地方。</div></div>';
    }
    openModal('<div class="bili-mhd"><div class="bili-mt">闪回' + (kws.length ? ' · 只看关键词' : '') + '</div>' +
      '<button class="bili-mx" data-mx="1" type="button">✕</button></div>' +
      '<div class="bili-mhsub">' + ee(title) + '</div>' +
      '<div class="bili-mbody">' +
      (kws.length
        ? '<p>合上视频和笔记，只看下面这几个关键词，用 2 分钟回忆刚才这节课。</p>'
        : '<p>合上笔记，不看字幕，用 2 分钟快速回忆刚才这节课。</p>') +
      '<p><b>闪回不是复盘：</b>不带情绪、不判断对错；想不起来的问题直接跳过，速度越快越好。</p>' +
      '<p>它的目的只有一个：给大脑发个信号——这些信息要加工整理。</p></div>' +
      kwHTML +
      '<div class="bili-flashbox" id="biliFlashBox">' +
      '<div class="bili-flashtime" id="biliFlashTime">02:00</div>' +
      '<div class="bili-flashbtns"><button class="bili-mbtn primary" type="button" data-flashstart="1">开始闪回</button>' +
      '<button class="bili-mbtn" type="button" data-mx="1">跳过</button></div></div>');
  }
  function startFlash(){
    if(ST.flashTimer) return;
    ST.flashEndAt = Date.now() + 120000;
    var box = Q('#biliFlashBox'); if(!box) return;
    box.innerHTML = '<div class="bili-flashtime" id="biliFlashTime">02:00</div>' +
      '<div class="bili-flashbtns"><button class="bili-mbtn" type="button" data-flashdone="1">提前完成</button></div>';
    ST.flashTimer = setInterval(function(){
      var left = Math.max(0, Math.ceil((ST.flashEndAt - Date.now()) / 1000));
      var t = Q('#biliFlashTime'); if(t) t.textContent = flashTimeText(left);
      if(left <= 0) finishFlash();
    }, 250);
  }
  function finishFlash(){
    stopFlash();
    var box = Q('#biliFlashBox'); if(!box) return;
    var more = flashKeywords().length ? '<button class="bili-mbtn primary" type="button" data-flowfocus="1">看导图</button>' : '';
    box.innerHTML = '<div class="bili-flashok">闪回完成</div>' +
      '<div class="bili-flashsub">' + (isUniMode() ? '下一步：先闪回，再写作业；写题前先理清知识点和逻辑框架。卡住了再查课或按笔记时间点回教材。' : '下一步：先闪回，再写作业；写题前先理清知识点和逻辑框架。卡住了再查课或问老师。') + '</div>' +
      '<div class="bili-flashbtns">' + more + '<button class="bili-mbtn" type="button" data-mx="1">关闭</button></div>';
  }
  function focusFlowEditor(){
    closeModal();
    if(ST.video && ST.video.cid) openMapEditor(groupKey(ST.video.bvid, ST.video.cid));
    else tip('视频还没准备好');
  }
  function onVideoEnded(){
    lpEnd();
    if(ST.view !== 'play' || !ST.video) return;
    if(ST.modalOpen) return;
    openFlashbackModal();
  }
  function showMethod(){
    if(NO_BILI){
      openModal('<div class="bili-mhd"><div class="bili-mt">导图 · 关键词与结构</div>' +
        '<button class="bili-mx" data-mx="1" type="button">✕</button></div>' +
        '<div class="bili-mbody">' +
        '<p><b>只记关键词：</b>一个节点只写几个字，不抄句子。能用一个词就别用一个句子；关键词越少，回忆越费劲，但回忆成功一次，记得越牢。</p>' +
        '<p><b>大纲和导图：</b>同一个内容可以点右上角在「大纲」和「导图」之间切换：大纲方便快速添词，导图方便看结构和回忆。添加子主题、前插同级、后插同级、改名、删除都在底部。</p>' +
        '<p><b>按结构画导图：</b>中心是一个主题，分支按自己拆的结构。学一个新东西，先想它是什么、为什么、包含什么、用来干什么；有过程的按之前 / 之中 / 之后拆；拆不开就分主观客观、内部外部、直接间接。</p>' +
        '<p><b>一张图代替一本书：</b>把整块内容压缩到一张导图上，按章节或结构找自己卡住的地方；想不起来就回原文或资料里看。</p>' +
        '<p><b>自测：</b>先只看结构和章节，凭记忆回忆下面的关键词；想不起来再点开节点看。结构不强的科目（比如英语）不用硬做导图。</p>' +
        '<p style="color:var(--dim)">在这个页面里：点「新建导图」开始，随时加子节点；一周后再回来补一顿。</p>' +
        '</div><div class="bili-mbtns"><button class="bili-mbtn" data-mx="1" type="button">关闭</button></div>');
      return;
    }
    openModal('<div class="bili-mhd"><div class="bili-mt">看视频 · 关键词与导图</div>' +
      '<button class="bili-mx" data-mx="1" type="button">✕</button></div>' +
      '<div class="bili-mbody">' +
      '<p><b>看视频就是上课：</b>不是躺着刷、不是收集“看过了”的满足感。坐直、暂停推敲、想清楚再继续；看不懂就回退。</p>' +
      '<p><b>只记关键词：</b>看课时只写几个字，不抄句子。导图里只放关键词，不放图片、不写详细解释；能用一个词就别用一个句子。关键词越少，回忆越费劲；但回忆成功一次，记得越牢。忘了背后的解释，就回视频点那个时间再看。</p>' +
      '<p><b>大纲和导图：</b>同一个内容可以点右上角在「大纲」和「导图」之间切换：大纲方便快速添词，导图方便看结构和回忆。添加子主题、前插同级、后插同级、改名、删除都在底部。</p>' +
      '<p><b>按结构画导图：</b>中心是这节课，分支按章节或自己拆的结构。学一个新东西，先想它是什么、为什么、包含什么、用来干什么；有过程的按之前 / 之中 / 之后拆；拆不开就分主观客观、内部外部、直接间接。</p>' +
      '<p><b>一张图代替一本书：</b>把整门课压缩到一张导图上，按章节找自己卡住的地方，想不起来就回播放页看那一讲。用电子导图，不用一次画完：每次用都可以再改、再补。不要把别人的导图拿来用，自己画和改的过程才有用。</p>' +
      '<p><b>自测：</b>先只看章节和结构，凭记忆回忆下面的关键词；想不起来再点开节点看。闪回也是只看关键词回忆两分钟。结构不强的科目（比如英语）不用硬做导图。</p>' +
      '<p style="color:var(--dim)">在这个页面里：播放时点「＋ 关键词」只记几个字；看完点「闪回」；再回到「导图」打开，按结构整理、随时加子节点，一周后再回来补一顿。</p>' +
      '</div><div class="bili-mbtns"><button class="bili-mbtn" data-mx="1" type="button">关闭</button></div>');
  }

  /* ---------------- B站登录（扫码；Cookie 只存本机） ---------------- */
  function showLoginUnavailable(){
    openModal('<div class="bili-mhd"><div class="bili-mt">B站账号</div><button class="bili-mx" data-mx="1" type="button">✕</button></div>' +
      '<div class="bili-mbody"><p>登录和文字稿需要在 App 里使用（或通过 server.py 打开）。</p></div>' +
      '<div class="bili-mbtns"><button class="bili-mbtn" data-mx="1" type="button">关闭</button></div>');
  }
  function renderAccount(){
    var u = ST.user || {};
    openModal('<div class="bili-mhd"><div class="bili-mt">B站账号</div><button class="bili-mx" data-mx="1" type="button">✕</button></div>' +
      '<div class="bili-mbody"><p>已登录：<b>' + ee(u.uname || '') + '</b></p>' +
      '<p>登录信息只保存在本机，用来读取你自己的字幕，不会上传。</p></div>' +
      '<div class="bili-mbtns"><button class="bili-mbtn" type="button" data-logout="1">退出登录</button>' +
      '<button class="bili-mbtn" type="button" data-mx="1">关闭</button></div>');
  }
  function openAccount(){
    if(!canLogin()){ showLoginUnavailable(); return; }
    openModal('<div class="bili-mhd"><div class="bili-mt">B站账号</div><button class="bili-mx" data-mx="1" type="button">✕</button></div>' +
      '<div class="bili-subempty">正在读取账号…</div>');
    refreshLogin().then(function(u){
      if(!ST.modalOpen) return;
      if(u) renderAccount(); else openLoginModal(null);
    });
  }
  function renderLoginModal(){
    openModal('<div class="bili-mhd"><div class="bili-mt">登录 B 站</div><button class="bili-mx" data-mx="1" type="button">✕</button></div>' +
      '<div class="bili-qrbox" id="biliQrBox"><span style="color:#555;font-size:12px">正在获取二维码…</span></div>' +
      '<div class="bili-qrstatus" id="biliQrStatus">正在获取二维码…</div>' +
      '<div class="bili-mbtns"><button class="bili-mbtn" id="biliQrRefresh" type="button">刷新二维码</button>' +
      '<button class="bili-mbtn" type="button" data-mx="1">关闭</button></div>' +
      '<div class="bili-loginNote">登录用来读取你自己的 B 站字幕（含 AI 字幕）和 B 站按账号开放的高清画质。登录信息只存在本机，不会上传到任何第三方。公开字幕不登录也能读；1080P 高清登录即可，不需要大会员；1080P 高码率 / 高帧率才需要大会员。</div>');
  }
  function openLoginModal(after){
    if(ST.user){ if(after) after(); else tip('已经登录 B 站'); return; }
    if(!canLogin()){ showLoginUnavailable(); return; }
    ST.afterLogin = after || null;
    renderLoginModal();
    startQr();
  }
  function makeQr(url){
    if(typeof qrcode !== 'function') throw new Error('二维码组件没有加载');
    var qr = qrcode(0, 'M'); qr.addData(url); qr.make();
    return qr.createImgTag(5, 8, 'B站登录二维码');
  }
  function qrStatus(msg){
    var e = Q('#biliQrStatus'); if(e) e.textContent = msg;
  }
  function startQr(){
    if(!ST.modalOpen) return;
    var token = ++ST.qrToken;
    if(ST.qrTimer){ clearTimeout(ST.qrTimer); ST.qrTimer = null; }
    var box = Q('#biliQrBox'), st = Q('#biliQrStatus');
    if(box) box.innerHTML = '<span style="color:#555;font-size:12px">正在获取二维码…</span>';
    if(st) st.textContent = '正在获取二维码…';
    biliGet('https://passport.bilibili.com/x/passport-login/web/qrcode/generate', 15000).then(function(t){
      if(token !== ST.qrToken) return;
      var j = JSON.parse(t); if(j.code !== 0) throw new Error(j.message || '获取二维码失败');
      var d = j.data || {};
      if(!d.url || !d.qrcode_key) throw new Error('没有拿到二维码');
      if(box){ try{ box.innerHTML = makeQr(d.url); }catch(e){ box.textContent = '二维码生成失败'; throw e; } }
      if(st) st.textContent = '请用 B 站 App 扫一扫';
      pollQr(token, d.qrcode_key, 0);
    }).catch(function(e){
      if(token !== ST.qrToken) return;
      if(st) st.textContent = '获取二维码失败：' + ((e && e.message) || e);
    });
  }
  function applyLoginUrlCookies(u){
    var ps = [];
    try{
      var q = String(u || '').split('?')[1] || '';
      var names = {SESSDATA:1, bili_jct:1, DedeUserID:1, DedeUserID__ckMd5:1, sid:1};
      q.split('&').forEach(function(kv){
        var i = kv.indexOf('='); if(i < 0) return;
        var k = kv.slice(0, i), v = kv.slice(i + 1);
        if(names[k]) ps.push(setBiliCookie(k, v));
      });
    }catch(e){}
    return Promise.all(ps);
  }
  function finishQrLogin(token, tries){
    if(token !== ST.qrToken) return;
    refreshLogin().then(function(u){
      if(token !== ST.qrToken) return;
      if(u){
        var after = ST.afterLogin; ST.afterLogin = null;
        closeModal();
        tip('已登录：' + (u.uname || ''));
        if(after) setTimeout(after, 100);
      }else{
        if(tries < 3){ ST.qrTimer = setTimeout(function(){ finishQrLogin(token, tries + 1); }, 700); }
        else qrStatus('登录还没生效，请刷新二维码重试');
      }
    });
  }
  function pollQr(token, key, n){
    if(token !== ST.qrToken || !ST.modalOpen) return;
    if(n > 60){ qrStatus('二维码过期了，点「刷新二维码」'); return; }
    biliGet('https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=' + encodeURIComponent(key), 15000).then(function(t){
      if(token !== ST.qrToken || !ST.modalOpen) return;
      var j = JSON.parse(t), d = j.data || {};
      var c = Number(d.code);
      if(c === 0){
        qrStatus('登录成功，正在确认…');
        applyLoginUrlCookies(d.url).then(function(){ finishQrLogin(token, 0); });
        return;
      }
      if(c === 86090) qrStatus('已扫码，请在手机 B 站里点确认');
      else if(c === 86038){ qrStatus('二维码过期了，点「刷新二维码」'); return; }
      else if(c === 86101) qrStatus('请用 B 站 App 扫一扫');
      else if(c === 86058 || c === 86064) qrStatus('手机上的确认还没完成，稍等一下');
      else qrStatus((d.message || j.message || '等待扫码'));
      ST.qrTimer = setTimeout(function(){ pollQr(token, key, n + 1); }, 2000);
    }).catch(function(e){
      if(token !== ST.qrToken || !ST.modalOpen) return;
      qrStatus('网络错误：' + ((e && e.message) || e));
      ST.qrTimer = setTimeout(function(){ pollQr(token, key, n + 1); }, 3000);
    });
  }
  function logout(){
    try{ if(window.Bili && typeof window.Bili.clear === 'function') window.Bili.clear(); }catch(e){}
    if(!STANDALONE){ try{ fetch('/api/bili?clear=1', {cache:'no-store'}).catch(function(){}); }catch(e){} }
    ST.user = null; ST.userChecked = true; updateAcct(); closeModal(); tip('已退出登录');
  }

  /* ---------------- 字幕 / 文字稿 ---------------- */
  function currentPartName(){
    try{ if(ST.parts && ST.parts[ST.partIdx]) return ST.parts[ST.partIdx].part || ''; }catch(e){}
    return '';
  }
  function fetchPlayerV2(cid, videoObj){
    var v = videoObj || ST.video; if(!v) return Promise.reject(new Error('没有视频'));
    var plain = 'https://api.bilibili.com/x/player/v2?bvid=' + encodeURIComponent(v.bvid) + '&cid=' + encodeURIComponent(cid);
    function parse(t){
      var j; try{ j = JSON.parse(t); }catch(e){ throw new Error('B站返回格式不对'); }
      if(j.code !== 0) throw new Error(apiErr(j));
      return j.data || {};
    }
    if(v.aid){
      return wbiUrl('/x/player/wbi/v2', { aid:v.aid, cid:cid })
        .then(function(u){ return biliGet(u, 25000); })
        .catch(function(){ return biliGet(plain, 25000); })
        .then(parse);
    }
    return biliGet(plain, 25000).then(parse);
  }
  function chooseTrack(list){
    var i, t;
    for(i = 0; i < list.length; i++){
      t = list[i]; var lan = String(t.lan || ''), doc = String(t.lan_doc || '');
      if(t.subtitle_url && lan.indexOf('ai-') !== 0 && (lan.indexOf('zh') === 0 || /中文|汉语|简体|繁体/.test(doc))) return i;
    }
    for(i = 0; i < list.length; i++){ if(list[i].subtitle_url && String(list[i].lan || '').indexOf('ai-') !== 0) return i; }
    for(i = 0; i < list.length; i++){ if(list[i].subtitle_url) return i; }
    for(i = 0; i < list.length; i++){ if(String(list[i].lan || '').indexOf('ai-') !== 0) return i; }
    return 0;
  }
  function openTranscript(){
    if(!ST.video || !ST.video.cid){ tip('视频还没准备好'); return; }
    var vd = videoEl(); if(vd){ try{ vd.pause(); }catch(e){} }
    var pv = Q('#biliPlayView'); if(pv) pv.scrollTop = 0;
    ST.subQuery = '';
    resetAiState();
    var seq = ++ST.subSeq;
    openModal('<div class="bili-mhd"><div class="bili-mt">文字稿</div><button class="bili-mx" data-mx="1" type="button">✕</button></div>' +
      '<div class="bili-subempty">正在读取字幕…</div>', 'trans');
    fetchPlayerV2(ST.video.cid).then(function(d){
      if(seq !== ST.subSeq) return;
      ST.pv = d;
      ST.chapters = ((d.view_points) || []).filter(function(x){ return x && x.content && Number(x.from) >= 0; });
      ST.chapters.sort(function(a,b){ return Number(a.from) - Number(b.from); });
      renderChapters();
      var gkt = groupKey(ST.video.bvid, ST.video.cid);
      if(ST.notes[gkt]) applyGroupChapters(ST.notes[gkt], ST.chapters);
      if(ST.view === 'play') renderVNotes();
      if(ST.view === 'main' && ST.tab === 'notes') renderNotes();
      var tr = ((d.subtitle || {}).subtitles) || [];
      if(tr.length){
        ST.tracks = tr;
        var hasUrl = tr.some(function(t){ return !!t.subtitle_url; });
        if(!hasUrl && !ST.user && canLogin()){
          openLoginModal(function(){ openTranscript(); });
          return;
        }
        loadTrack(seq, chooseTrack(tr));
        return;
      }
      if(d.need_login_subtitle && !ST.user && canLogin()){
        openLoginModal(function(){ openTranscript(); });
        return;
      }
      showNoTranscript(!!d.need_login_subtitle);
    }).catch(function(e){
      if(seq !== ST.subSeq) return;
      openModal('<div class="bili-mhd"><div class="bili-mt">文字稿</div><button class="bili-mx" data-mx="1" type="button">✕</button></div>' +
        '<div class="bili-mbody"><p>读取字幕失败：' + ee((e && e.message) || e) + '</p></div>' +
        '<div class="bili-mbtns"><button class="bili-mbtn" type="button" data-mx="1">关闭</button></div>');
    });
  }
  function renderTranscriptShell(){
    var v = ST.video || {}, tracks = ST.tracks || [];
    var langs = '';
    if(tracks.length > 1){
      langs = '<div class="bili-sublangs">' + tracks.map(function(t, i){
        var doc = t.lan_doc || t.lan || ('字幕 ' + (i+1));
        var ai = String(t.lan || '').indexOf('ai-') === 0 ? ' · AI' : '';
        return '<button class="bili-vchip' + (i === ST.subLang ? ' on' : '') + '" data-sublang="' + i + '" type="button">' + ee(doc + ai) + '</button>';
      }).join('') + '</div>';
    }
    openModal('<div class="bili-mhd"><div class="bili-mt">文字稿</div><button class="bili-mx" data-mx="1" type="button">✕</button></div>' +
      '<div class="bili-mhsub">' + ee(v.title || v.bvid || '') + (currentPartName() ? ' · ' + ee(currentPartName()) : '') + ' · 点一句跳转；播放时当前句会亮</div>' +
      langs +
      '<div class="bili-subsearch"><input id="biliSubSearch" type="search" placeholder="搜字幕关键词，或问 AI" autocomplete="off">' +
      '<button type="button" data-aifind="1">AI 找</button></div>' +
      '<div class="bili-aibox" id="biliAiBox" hidden></div>' +
      '<div class="bili-mbtns">' +
        '<button class="bili-mbtn primary" type="button" data-subcopy="1">复制全文</button>' +
        '<button class="bili-mbtn" type="button" data-exporttoggle="1">导出文稿 ▾</button>' +
      '</div>' +
      '<div class="bili-exportmenu" id="biliExportMenu" hidden>' +
        '<button class="bili-exportopt" type="button" data-subsave="txt"><b>纯文字 · TXT</b><span>去掉时间，合并成段落，手机记事本就能读</span></button>' +
        '<button class="bili-exportopt" type="button" data-subsave="srt"><b>带时间字幕 · SRT</b><span>需要时间轴时用这个，给播放器/剪辑软件导入</span></button>' +
        '<button class="bili-exportopt" type="button" data-subsave="md"><b>笔记 · Markdown</b><span>同样去掉时间，按段落排好，方便继续整理</span></button>' +
        '<button class="bili-exportopt" type="button" data-subsave="vtt"><b>网页字幕 · VTT</b><span>网页视频用的字幕格式</span></button>' +
        '<div class="bili-exportwhere">保存到手机「下载 / 学习教练」文件夹。打开手机的文件管理，进「下载」→「学习教练」就能找到。</div>' +
      '</div>' +
      '<div class="bili-subbox" id="biliSubBox"><div class="bili-subempty">正在读取字幕…</div></div>' +
      '<div class="bili-loginNote">点一句：视频跳到那一句，播放时当前句会亮。复制整篇用上面的「复制全文」；要带时间轴就用导出里的 SRT/VTT。</div>', 'trans');
    var si = Q('#biliSubSearch'); if(si) si.value = ST.subQuery || '';
  }
  function resolveSubUrl(track, videoObj){
    if(track && track.subtitle_url) return Promise.resolve(normPic(track.subtitle_url));
    var v = videoObj || ST.video;
    if(v && v.aid && v.cid){
      var u = 'https://api.bilibili.com/x/player/v2/ai/subtitle/search/stat?aid=' +
        encodeURIComponent(v.aid) + '&cid=' + encodeURIComponent(v.cid);
      return biliGet(u, 20000).then(function(t){
        var j; try{ j = JSON.parse(t); }catch(e){ throw new Error('B站返回格式不对'); }
        if(j.code === 0 && j.data && j.data.subtitle_url) return normPic(j.data.subtitle_url);
        throw new Error('没有拿到 AI 字幕地址');
      });
    }
    return Promise.reject(new Error('这个字幕没有地址'));
  }
  function getSubLines(track, videoObj){
    return resolveSubUrl(track, videoObj).then(function(u){
      return biliGet(u, 25000).then(function(t){
        var j; try{ j = JSON.parse(t); }catch(e){ throw new Error('字幕格式不对'); }
        var body = j && j.body;
        if(!body || !body.length) throw new Error('这个字幕里没有内容');
        var lines = [], i, it, c;
        for(i = 0; i < body.length; i++){
          it = body[i] || {}; c = cleanText(it.content || '').replace(/\s+/g, ' ').trim();
          if(!c) continue;
          lines.push({ from:Number(it.from) || 0, to:Number(it.to) || 0, content:c });
        }
        lines.sort(function(a,b){ return a.from - b.from; });
        if(!lines.length) throw new Error('这个字幕里没有内容');
        return { lines:lines, ai: !!(j && j.type === 'AIsubtitle'),
          langDoc: (track.lan_doc || track.lan || ''), url:u };
      });
    });
  }
  /* ---------------- 视频字幕（原生 <track>，直接叠在视频上） ---------------- */
  function ccSilence(ms){
    ST.ccSilent = true;
    if(ST.ccSilentTimer) clearTimeout(ST.ccSilentTimer);
    ST.ccSilentTimer = setTimeout(function(){ ST.ccSilent = false; }, ms || 150);
  }
  function ccClearTrackEls(){
    var vd = videoEl();
    if(vd){
      var ts = vd.querySelectorAll('track[data-cc="1"]');
      for(var i = 0; i < ts.length; i++){
        try{ if(ts[i].track) ts[i].track.mode = 'disabled'; }catch(e){}
        try{ ts[i].remove(); }catch(e){}
      }
      if(ts.length) ccSilence(160);
    }
    var urls = (ST.cc && ST.cc.urls) || [];
    for(var j = 0; j < urls.length; j++){ try{ URL.revokeObjectURL(urls[j]); }catch(e){} }
    if(ST.cc) ST.cc.urls = [];
  }
  function ccUpdateButton(){
    var b = Q('#biliVCC'); if(!b) return;
    var c = ST.cc || {};
    if(c.loading){
      b.textContent = '字幕…'; b.disabled = true; b.classList.remove('on'); b.title = '正在读取字幕';
      return;
    }
    b.disabled = false;
    var on = !!(c.available && ST.ccOn);
    b.textContent = on ? '字幕 开' : '字幕';
    b.classList.toggle('on', on);
    b.title = c.available ? (on ? '关闭视频字幕' : '显示视频字幕')
      : ((c.needLogin && !ST.user) ? '需要登录 B 站才能读取 AI 字幕' : '视频字幕');
  }
  function ccReset(cid, startLoading){
    ccClearTrackEls();
    if(ST.ccTimer){ clearTimeout(ST.ccTimer); ST.ccTimer = null; }
    ST.cc.seq++;
    ST.cc.cid = cid ? String(cid) : '';
    ST.cc.available = false; ST.cc.needLogin = false; ST.cc.label = '';
    ST.ccOn = false;
    ST.cc.loading = !!(startLoading && ST.ccPref);
    ccUpdateButton();
  }
  function ccVttText(lines){
    var out = 'WEBVTT\n\n', n = 0;
    for(var i = 0; i < lines.length; i++){
      var l = lines[i], a = Number(l.from) || 0, b = Number(l.to) || 0;
      if(!isFinite(a) || !isFinite(b) || b <= a) continue;
      var txt = String(l.content || '').replace(/\s+/g, ' ').trim()
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/-->/g, '→');
      if(!txt) continue;
      n++;
      out += n + '\n' + vttTime(a) + ' --> ' + vttTime(b) + '\n' + txt + '\n\n';
    }
    return n ? out : '';
  }
  function ccTracksShowing(){
    var vd = videoEl(); if(!vd) return false;
    var ts = vd.querySelectorAll('track[data-cc="1"]');
    for(var i = 0; i < ts.length; i++){
      try{ if(ts[i].track && ts[i].track.mode === 'showing') return true; }catch(e){}
    }
    return false;
  }
  function ccSetTracksMode(show){
    var vd = videoEl(); if(!vd) return;
    var ts = vd.querySelectorAll('track[data-cc="1"]'), has = false;
    if(ts.length) ccSilence(180);
    for(var i = 0; i < ts.length; i++){
      try{
        if(ts[i].track){ has = true; ts[i].track.mode = show ? 'showing' : 'disabled'; }
      }catch(e){}
    }
    ST.ccOn = !!(show && has && ST.cc.available);
    ccUpdateButton();
  }
  function ccAddTrack(lines, label, lang){
    var vd = videoEl(); if(!vd) return false;
    var vtt = ccVttText(lines);
    if(!vtt || vtt.indexOf('-->') < 0) return false;
    var url = URL.createObjectURL(new Blob([vtt], { type:'text/vtt;charset=utf-8' }));
    ST.cc.urls = ST.cc.urls || [];
    ST.cc.urls.push(url);
    var el = document.createElement('track');
    el.kind = 'subtitles';
    el.label = label || '字幕';
    el.srclang = lang || 'zh-CN';
    el.src = url;
    el.default = false;
    el.setAttribute('data-cc', '1');
    vd.appendChild(el);
    try{
      if(el.track){
        el.track.mode = 'disabled';
        if(el.track.addEventListener) el.track.addEventListener('change', ccHandleTrackChange);
      }
    }catch(e){}
    return true;
  }
  function ccHandleTrackChange(){
    if(ST.ccSilent) return;
    var vd = videoEl();
    if(!vd || vd.readyState < 2) return;
    if(!ST.cc || !ST.cc.available) return;
    var on = ccTracksShowing();
    if(on !== !!ST.ccOn){
      ST.ccOn = on; ST.ccPref = on; saveJ(KEYS.cc, on);
      ccUpdateButton();
    }
  }
  function ccMaybeLogin(){
    if(ST.user || !canLogin()) return;
    var vd = videoEl(); if(vd && !vd.paused){ try{ vd.pause(); }catch(e){} }
    tip('这个视频的字幕需要登录 B 站');
    openLoginModal(function(){ ccLoadCurrent(true); });
  }
  function ccLoadFromPv(pv, cid, opts){
    opts = opts || {};
    var v = ST.video;
    if(!v || !v.cid || String(v.cid) !== String(cid)) return;
    var seq = ++ST.cc.seq;
    ST.cc.cid = String(cid);
    ST.cc.available = false; ST.cc.needLogin = false; ST.cc.label = '';
    ST.cc.loading = true; ST.ccOn = false;
    ccUpdateButton();
    var tr = ((pv.subtitle || {}).subtitles) || [];
    if(!tr.length){
      ST.cc.loading = false;
      ST.cc.needLogin = !!pv.need_login_subtitle;
      ccUpdateButton();
      if(opts.user && ST.cc.needLogin) ccMaybeLogin();
      else if(opts.user) tip('这个视频没有可用字幕');
      return;
    }
    var hasUrl = tr.some(function(t){ return !!t.subtitle_url; });
    if(!hasUrl && !ST.user && canLogin()){
      ST.cc.loading = false; ST.cc.needLogin = true;
      ccUpdateButton();
      if(opts.user) ccMaybeLogin();
      return;
    }
    var idx = chooseTrack(tr), track = tr[idx];
    getSubLines(track, v).then(function(res){
      if(seq !== ST.cc.seq) return;
      if(!ST.video || String(ST.video.cid) !== String(cid)) return;
      ccClearTrackEls();
      var label = res.langDoc || track.lan_doc || '字幕';
      var lang = String(track.lan || '').replace(/^ai-/, '') || 'zh-CN';
      if(!ccAddTrack(res.lines, label, lang)){
        ST.cc.loading = false; ccUpdateButton();
        if(opts.user) tip('这个视频的字幕内容为空');
        return;
      }
      ST.cc.available = true; ST.cc.loading = false; ST.cc.needLogin = false; ST.cc.label = label;
      ST.ccOn = false;
      ccSetTracksMode(!!ST.ccPref);
    }).catch(function(e){
      if(seq !== ST.cc.seq) return;
      ST.cc.loading = false; ST.cc.available = false;
      ccUpdateButton();
      if(opts.user) tip('字幕读取失败：' + ((e && e.message) || e));
    });
  }
  function ccLoadCurrent(show){
    var v = ST.video; if(!v || !v.cid){ tip('视频还没准备好'); return; }
    var cid = String(v.cid);
    if(show){ ST.ccPref = true; saveJ(KEYS.cc, true); }
    if(ST.cc.available && String(ST.cc.cid) === cid){ ccSetTracksMode(!!show); return; }
    if(ST.cc.needLogin && !ST.user && canLogin()){ if(show) ccMaybeLogin(); return; }
    ST.cc.loading = true; ccUpdateButton();
    fetchPlayerV2(cid, v).then(function(pd){
      if(!ST.video || String(ST.video.cid) !== cid) return;
      if(!ST.ccPref && !show){ ST.cc.loading = false; ccUpdateButton(); return; }
      ccLoadFromPv(pd, cid, { user:!!show });
    }).catch(function(e){
      if(!ST.video || String(ST.video.cid) !== cid) return;
      ST.cc.loading = false; ccUpdateButton();
      if(show) tip('字幕读取失败：' + ((e && e.message) || e));
    });
  }
  function ccToggle(){
    if(!ST.video || !ST.video.cid){ tip('视频还没准备好'); return; }
    if(ST.cc.loading) return;
    var cid = String(ST.video.cid);
    if(ST.cc.available && String(ST.cc.cid) === cid){
      var on = !ST.ccOn;
      ST.ccPref = on; saveJ(KEYS.cc, on);
      ccSetTracksMode(on);
      return;
    }
    ccLoadCurrent(true);
  }
  function loadTrack(seq, idx){
    var list = ST.tracks || [], track = list[idx];
    if(!track) return;
    ST.subLang = idx;
    resetAiState();
    renderTranscriptShell();
    var box = Q('#biliSubBox');
    if(box) box.innerHTML = '<div class="bili-subempty">正在读取字幕…</div>';
    var needLogin = !track.subtitle_url;
    getSubLines(track, ST.video).then(function(res){
      if(seq !== ST.subSeq) return;
      ST.sub = { idx:idx, lines:res.lines, ai:res.ai, langDoc:res.langDoc, url:res.url };
      renderSubLines();
    }).catch(function(e){
      if(seq !== ST.subSeq) return;
      if(needLogin && !ST.user && canLogin()){
        openLoginModal(function(){ openTranscript(); });
        return;
      }
      var b = Q('#biliSubBox');
      if(b) b.innerHTML = '<div class="bili-subempty">读取字幕失败：' + ee((e && e.message) || e) + '<br>这个视频可能没有可导出的字幕。</div>';
    });
  }
  function transcriptSplitPieces(text){
    var out = [], buf = '', ends = '。！？!?…', close = '”’」』）)】》"]';
    for(var i = 0; i < text.length; i++){
      var ch = text.charAt(i);
      buf += ch;
      var isEnd = ends.indexOf(ch) >= 0;
      if(ch === '.'){
        var nx = text.charAt(i + 1);
        var before = buf.slice(0, -1).replace(/\s+/g, '');
        if((nx === '' || /\s/.test(nx)) && !/^\d+$/.test(before)) isEnd = true;
      }
      if(isEnd){
        var j = i + 1;
        while(j < text.length && close.indexOf(text.charAt(j)) >= 0){ buf += text.charAt(j); i = j; j++; }
        out.push({ text:buf, end:true });
        buf = '';
      }
    }
    if(buf) out.push({ text:buf, end:false });
    return out;
  }
  function transcriptSentenceData(lines){
    var sents = [], cur = '', curFrom = 0, curTo = 0, curGap = 0, prevTo = 0, seen = false;
    function flush(to){
      var tx = transcriptCueClean(cur);
      if(tx) sents.push({ text:tx, from:curFrom, to:(to == null ? curTo : to), gapBefore:curGap });
      cur = ''; curGap = 0;
    }
    for(var i = 0; i < lines.length; i++){
      var l = lines[i] || {};
      var text = transcriptCueClean(l.content);
      if(!text) continue;
      var from = Number(l.from) || 0, to = Number(l.to) || from;
      var gap = seen ? Math.max(0, from - prevTo) : 0;
      if(cur && gap > 1.0 && cur.length >= 8) flush(prevTo);
      var pieces = transcriptSplitPieces(text);
      for(var pi = 0; pi < pieces.length; pi++){
        var p = pieces[pi];
        if(!cur){
          cur = p.text;
          curFrom = from;
          curGap = (pi === 0 ? gap : 0);
        }else{
          cur = transcriptJoin(cur, p.text);
        }
        curTo = to;
        if(p.end) flush(to);
      }
      if(cur && cur.length >= 16) flush(to);
      prevTo = to; seen = true;
    }
    if(cur) flush(prevTo);
    return sents;
  }
  function transcriptReadParagraphs(lines){
    var sents = transcriptSentenceData(lines), paras = [], para = [], len = 0;
    sents.forEach(function(s){
      if(para.length && (s.gapBefore > 2.6 || len + s.text.length > 210)){
        paras.push(para); para = []; len = 0;
      }
      para.push(s); len += s.text.length;
    });
    if(para.length) paras.push(para);
    return paras;
  }
  function transcriptReaderHTML(s){
    var paras = transcriptReadParagraphs(s.lines || []);
    if(!paras.length) return '<div class="bili-subempty">这个字幕里没有内容。</div>';
    var h = '<div class="bili-treader">';
    paras.forEach(function(para){
      h += '<div class="bili-tpara">';
      para.forEach(function(sent){
        h += '<div class="bili-tsent" data-tsent="1" data-t="' + (Number(sent.from) || 0) +
          '" data-to="' + (Number(sent.to) || 0) + '" title="跳到 ' + fmtSec(sent.from) + '">' +
          ee(sent.text) + '</div>';
      });
      h += '</div>';
    });
    h += '</div>';
    return h;
  }
  function transcriptReadText(lines){
    var paras = transcriptReadParagraphs(lines);
    return paras.map(function(para){
      var out = '', prev = '';
      para.forEach(function(s){
        if(prev && transcriptJoin(prev, s.text).length > prev.length + s.text.length) out += ' ';
        out += s.text; prev = s.text;
      });
      return out;
    }).join('\n\n');
  }
  function renderSubLines(){
    var box = Q('#biliSubBox'), s = ST.sub;
    if(!box || !s) return;
    var q = String(ST.subQuery || '').toLowerCase(), rows = [];
    if(!q){
      box.innerHTML = transcriptReaderHTML(s);
      var vdr = videoEl();
      updateTranscriptHighlight(vdr ? vdr.currentTime : 0, true);
      return;
    }
    s.lines.forEach(function(l, i){
      if(l.content.toLowerCase().indexOf(q) >= 0) rows.push({ l:l, i:i });
    });
    if(!rows.length){
      box.innerHTML = '<div class="bili-subempty">没搜到「' + ee(ST.subQuery) + '」</div>';
      return;
    }
    box.innerHTML = rows.map(function(x){
      var l = x.l;
      return '<div class="bili-subline" data-subt="' + l.from + '">' +
        '<button class="bili-subltime" type="button" data-subt="' + l.from + '">' + fmtSec(l.from) + '</button>' +
        '<div class="bili-subltext">' + ee(l.content) + '</div></div>';
    }).join('');
  }
  function aiReady(){
    if(typeof window.cfg !== 'function' || typeof window.streamXHR !== 'function') return false;
    if(STANDALONE){
      var c = window.cfg();
      return !!(c && String(c.api_key || '').trim());
    }
    return true;
  }
  function aiChunks(lines){
    var chunks = [], cur = [], size = 0;
    for(var i = 0; i < lines.length; i++){
      var add = String(lines[i].content || '').length + 16;
      if(cur.length && size + add > 24000){ chunks.push(cur); cur = []; size = 0; }
      cur.push(i); size += add;
    }
    if(cur.length) chunks.push(cur);
    return chunks;
  }
  function aiAskChunk(q, chunk, lines){
    return new Promise(function(resolve, reject){
      if(typeof window.cfg !== 'function' || typeof window.streamXHR !== 'function'){
        reject(new Error('AI 没有加载')); return;
      }
      var c = Object.assign({}, window.cfg(), { temperature: 0.2 });
      var sys = '你是课程视频的字幕检索助手。下面会给出一段带方括号编号和时间戳的字幕。\n' +
        '请根据用户想找的内容，找出最相关的 1～3 处。只能依据给定字幕，不要编造；找不到就返回 []。\n' +
        '只输出 JSON 数组，不要输出解释、Markdown 或代码块。格式：\n' +
        '[{"start": 起始编号, "end": 结束编号, "why": "一句话理由"}]\n' +
        'start/end 必须是方括号里的整数，end 不小于 start。';
      var rows = chunk.map(function(ix){
        var l = lines[ix];
        return '[' + (ix + 1) + '] ' + fmtSec(l.from) + ' ' + l.content;
      }).join('\n');
      var user = '想找：' + q + '\n\n字幕：\n' + rows;
      var acc = '';
      window.streamXHR(c, [{role:'system',content:sys},{role:'user',content:user}], function(d){ acc += d; }, 120000)
        .then(function(){ resolve(acc); }).catch(reject);
    });
  }
  function parseAiResults(text, n){
    var s = String(text || '').replace(/```[a-zA-Z]*/g, '').replace(/```/g, '').trim();
    var a = s.indexOf('['), b = s.lastIndexOf(']');
    if(a < 0 || b <= a) return null;
    var arr; try{ arr = JSON.parse(s.slice(a, b + 1)); }catch(e){ return null; }
    if(!Array.isArray(arr)) return null;
    var out = [];
    for(var i = 0; i < arr.length && out.length < 3; i++){
      var it = arr[i] || {};
      var st = Number(it.start != null ? it.start : (it.line != null ? it.line : it.index));
      var en = Number(it.end != null ? it.end : st);
      if(!isFinite(st) || !isFinite(en)) continue;
      st = Math.floor(st); en = Math.floor(en);
      if(st < 1) st = 1;
      if(en < st) en = st;
      if(st > n) continue;
      if(en > n) en = n;
      out.push({ start: st - 1, end: en - 1, why: String(it.why || '') });
    }
    return out;
  }
  function renderAiResults(){
    var box = Q('#biliAiBox'); if(!box) return;
    var s = ST.sub;
    if(!s || !ST.aiResults || !ST.aiResults.length){ box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = ST.aiResults.map(function(r, i){
      var sn = String((s.lines[r.start] || {}).content || '');
      if(r.end > r.start){
        var sn2 = String((s.lines[r.end] || {}).content || '');
        if(sn2) sn += ' ' + sn2;
      }
      if(sn.length > 84) sn = sn.slice(0, 84) + '…';
      var t = fmtSec(r.from) + (r.to && r.to > r.from ? ('–' + fmtSec(r.to)) : '');
      return '<button class="bili-airow" type="button" data-air="' + i + '">' +
        '<span class="t">' + t + '</span><span class="x">' + ee(sn) + '</span></button>';
    }).join('');
  }
  function runAiFind(q){
    q = String(q || '').trim();
    if(!q){ tip('输入想找的内容'); return; }
    if(!ST.sub || !ST.sub.lines.length){ tip('还没有字幕'); return; }
    if(ST.aiBusy) return;
    var box = Q('#biliAiBox'), btn = Q('[data-aifind]');
    if(!aiReady()){
      if(box){ box.hidden = false; box.innerHTML = '<div class="bili-aistat">先在主界面「设置」里填好模型 API Key，再用 AI 找位置。</div>'; }
      return;
    }
    var lines = ST.sub.lines;
    var allChunks = aiChunks(lines);
    var totalChunks = allChunks.length;
    var chunks = allChunks.length > 8 ? allChunks.slice(0, 8) : allChunks;
    var seq = ++ST.aiSeq;
    ST.aiBusy = true; ST.aiResults = []; ST.aiQuery = q;
    if(btn){ btn.disabled = true; btn.textContent = 'AI…'; }
    if(box){ box.hidden = false; box.innerHTML = '<div class="bili-aistat">AI 正在读字幕…</div>'; }
    ST.subQuery = '';
    renderSubLines();
    (async function(){
      for(var ci = 0; ci < chunks.length; ci++){
        if(seq !== ST.aiSeq || !ST.modalOpen || !ST.sub) return;
        var b = Q('#biliAiBox');
        if(b) b.innerHTML = '<div class="bili-aistat">AI 正在读字幕 ' + (ci + 1) + '/' + chunks.length + '…</div>';
        try{
          var out = await aiAskChunk(q, chunks[ci], lines);
          if(seq !== ST.aiSeq || !ST.modalOpen) return;
          var arr = parseAiResults(out, lines.length);
          if(arr && arr.length){
            ST.aiResults = arr.map(function(x){
              var l0 = lines[x.start], l1 = lines[x.end] || l0;
              return { start:x.start, end:x.end, from:l0.from,
                to:(l1 && l1.to) ? l1.to : (l0.to || 0), why:x.why || '' };
            });
            ST.aiBusy = false;
            if(btn){ btn.disabled = false; btn.textContent = 'AI 找'; }
            renderAiResults();
            return;
          }
        }catch(e){
          if(seq !== ST.aiSeq) return;
          ST.aiBusy = false;
          if(btn){ btn.disabled = false; btn.textContent = 'AI 找'; }
          if(b) b.innerHTML = '<div class="bili-aistat">AI 查找失败：' + ee((e && e.message) || e) + '</div>';
          return;
        }
      }
      if(seq !== ST.aiSeq) return;
      ST.aiBusy = false;
      if(btn){ btn.disabled = false; btn.textContent = 'AI 找'; }
      var bb = Q('#biliAiBox');
      if(bb) bb.innerHTML = '<div class="bili-aistat">AI 没找到，换个说法或直接用上面的关键词搜索。' +
        (totalChunks > chunks.length ? '（字幕太长，只查了前 8 段）' : '') + '</div>';
    })();
  }
  function transcriptCueClean(s){
    return String(s == null ? '' : s)
      .replace(/\u200b/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  function transcriptIsCJK(ch){ return /[\u3400-\u9fff]/.test(ch || ''); }
  function transcriptJoin(a, b){
    a = String(a || ''); b = String(b || '');
    if(!a) return b;
    if(!b) return a;
    var la = a.slice(-1), fb = b.charAt(0);
    if(/[，。！？、；：,.!?;:…]/.test(fb)) return a + b;
    if(/[A-Za-z0-9]/.test(la) && /[A-Za-z0-9]/.test(fb) && !transcriptIsCJK(la) && !transcriptIsCJK(fb)) return a + ' ' + b;
    if(!transcriptIsCJK(la) && !transcriptIsCJK(fb)){
      if(/[.!?,;:]$/.test(la)) return a + ' ' + b;
      if(/[A-Za-z0-9]$/.test(la)) return a + ' ' + b;
    }
    return a + b;
  }
  function transcriptMetaLines(v, s, part){
    var out = [];
    if(v.author) out.push('UP主：' + v.author);
    out.push('BV：' + v.bvid + (part ? ' · ' + part : ''));
    if(s && s.langDoc) out.push('字幕：' + s.langDoc);
    return out;
  }
  function transcriptText(kind){
    var s = ST.sub, v = ST.video; if(!s) return '';
    if(kind === 'srt'){
      return s.lines.map(function(l, i){
        return (i + 1) + '\n' + srtTime(l.from) + ' --> ' + srtTime(l.to) + '\n' + l.content + '\n';
      }).join('\n');
    }
    if(kind === 'vtt'){
      return 'WEBVTT\n\n' + s.lines.map(function(l, i){
        return (i + 1) + '\n' + vttTime(l.from) + ' --> ' + vttTime(l.to) + '\n' + l.content + '\n';
      }).join('\n');
    }
    var body = transcriptReadText(s.lines);
    var part = currentPartName();
    var meta = transcriptMetaLines(v, s, part);
    if(kind === 'md'){
      var md = ['# ' + (v.title || v.bvid), ''];
      if(meta.length){ md = md.concat(meta); md.push(''); }
      md.push(body);
      return md.join('\n').trim() + '\n';
    }
    var out = [v.title || v.bvid, ''];
    if(meta.length){ out = out.concat(meta); out.push(''); }
    out.push(body);
    return out.join('\n').trim() + '\n';
  }
  function showNoTranscript(needLogin){
    var can = canLogin() && !ST.user && needLogin;
    openModal('<div class="bili-mhd"><div class="bili-mt">文字稿</div><button class="bili-mx" data-mx="1" type="button">✕</button></div>' +
      '<div class="bili-mbody"><p>这个视频没有可用字幕。</p>' +
      (needLogin ? '<p>它可能有 AI 字幕，需要登录 B 站后才能读取。</p>' : '') +
      '<p>目前只读取 B 站自带的字幕（人工或 AI 字幕）；不做本地语音转文字。</p></div>' +
      '<div class="bili-mbtns">' +
      (can ? '<button class="bili-mbtn primary" type="button" data-login="1">登录 B 站</button>' : '') +
      '<button class="bili-mbtn" type="button" data-mx="1">关闭</button></div>');
  }


  /* ---------------- 批量导出文字稿（待看里的视频） ---------------- */
  function getVideoDetail(bvid){
    return biliGet('https://api.bilibili.com/x/web-interface/view?bvid=' + encodeURIComponent(bvid), 25000).then(function(t){
      var j; try{ j = JSON.parse(t); }catch(e){ throw new Error('B站返回格式不对'); }
      if(j.code !== 0) throw new Error(apiErr(j));
      return j.data || {};
    });
  }
  function setBatchNow(s){ var e = Q('#biliBatchNow'); if(e) e.textContent = s; }
  function logBatch(s){
    ST.batchLog.push(s);
    var b = Q('#biliBatchLog');
    if(b){ b.textContent = ST.batchLog.join('\n'); b.scrollTop = b.scrollHeight; }
  }
  function renderBatchShell(count){
    openModal('<div class="bili-mhd"><div class="bili-mt">批量导出文字稿</div><button class="bili-mx" data-mx="1" type="button">✕</button></div>' +
      '<div class="bili-mhsub">按当前顺序 · 共 ' + count + ' 个视频 · 每个视频合并各分P字幕，去掉时间，按段落存成 TXT</div>' +
      '<div class="bili-batchnow" id="biliBatchNow">准备开始…</div>' +
      '<div class="bili-batchlog" id="biliBatchLog"></div>' +
      '<div class="bili-loginNote">导出期间关掉这个窗口会取消。文件保存到手机「下载 / 学习教练」文件夹。多数 AI 字幕需要登录 B 站。</div>');
  }
  function batchBegin(){
    var list = visiblePicked();
    if(!list.length){ tip('当前列表还是空的'); return; }
    if(ST.view !== 'main') return;
    if(!canLogin()){ tip('批量导出需要在 App 里使用'); return; }
    if(!ST.user){
      var n = list.length;
      var scope = ST.cat === '__all' ? '待看' : (ST.cat === '__none' ? '未分类' : '「' + ST.cat + '」');
      openModal('<div class="bili-mhd"><div class="bili-mt">批量导出文字稿</div><button class="bili-mx" data-mx="1" type="button">✕</button></div>' +
        '<div class="bili-mhsub">' + ee(scope) + '里共 ' + n + ' 个视频</div>' +
        '<div class="bili-mbody"><p>会按当前顺序读取每个视频各分P的字幕，保存成不带时间的 TXT 文字稿。</p>' +
        '<p>多数课程的 AI 字幕需要登录 B 站后才能读取；不登录只能拿到公开字幕。</p></div>' +
        '<div class="bili-mbtns"><button class="bili-mbtn primary" type="button" data-batchgo="1">直接导出公开字幕</button>' +
        '<button class="bili-mbtn" type="button" data-login="batch">登录 B 站</button>' +
        '<button class="bili-mbtn" type="button" data-mx="1">取消</button></div>');
      return;
    }
    startBatch();
  }
  async function batchOne(v, seq, idx, total){
    var detail = await getVideoDetail(v.bvid);
    if(seq !== ST.batchSeq) return { cancelled:true };
    var pages = (detail.pages && detail.pages.length) ? detail.pages : [{ page:1, part:'', cid:detail.cid }];
    var video = {
      bvid: v.bvid, aid: detail.aid || v.aid || 0,
      title: detail.title || v.title || v.bvid,
      author: (detail.owner && detail.owner.name) || v.author || '',
      pic: normPic(detail.pic) || v.pic || '', cid: detail.cid
    };
    var blocks = [], missing = 0, needLogin = 0, got = 0, i;
    for(i = 0; i < pages.length; i++){
      if(seq !== ST.batchSeq) return { cancelled:true };
      setBatchNow('正在处理 ' + (idx + 1) + '/' + total + '：' + video.title +
        (pages.length > 1 ? (' · P' + (pages[i].page || i + 1)) : ''));
      try{
        var pv = await fetchPlayerV2(pages[i].cid, video);
        if(seq !== ST.batchSeq) return { cancelled:true };
        var tracks = ((pv.subtitle || {}).subtitles) || [];
        if(!tracks.length){
          if(pv.need_login_subtitle && !ST.user) needLogin++;
          missing++; continue;
        }
        var track = tracks[chooseTrack(tracks)];
        if(!track || !track.subtitle_url){
          if(!ST.user){ needLogin++; missing++; continue; }
        }
        var sub = await getSubLines(track, video);
        if(seq !== ST.batchSeq) return { cancelled:true };
        var head = pages.length > 1 ? ('P' + (pages[i].page || i + 1) +
          (pages[i].part ? (' · ' + pages[i].part) : '')) : '';
        var body = transcriptReadText(sub.lines);
        blocks.push((head ? head + '\n\n' : '') + body);
        got++;
      }catch(e){
        missing++;
      }
    }
    if(seq !== ST.batchSeq) return { cancelled:true };
    if(!blocks.length) return { saved:false, needLogin: needLogin > 0, noSub: needLogin === 0, summary:'' };
    var out = [video.title, ''];
    if(video.author) out.push('UP主：' + video.author);
    out.push('BV：' + video.bvid);
    if(missing) out.push('说明：有 ' + missing + ' 个分P没有可用字幕。');
    out.push('');
    out.push(blocks.join('\n\n'));
    var ok = saveTextFile(safeName(video.title + '_' + video.bvid + '_文字稿.txt'), out.join('\n'));
    return { saved: ok, needLogin: needLogin > 0, summary: '已保存' + (got > 1 ? ('（' + got + ' 个分P）') : '') };
  }
  function startBatch(){
    var items = visiblePicked();
    if(!items.length){ tip('当前列表还是空的'); return; }
    var seq = ++ST.batchSeq;
    ST.batchLog = [];
    renderBatchShell(items.length);
    var stats = { ok:0, noSub:0, needLogin:0, fail:0 };
    (async function(){
      for(var i = 0; i < items.length; i++){
        if(seq !== ST.batchSeq || !ST.modalOpen) return;
        setBatchNow('开始：' + (items[i].title || items[i].bvid));
        try{
          var res = await batchOne(items[i], seq, i, items.length);
          if(seq !== ST.batchSeq) return;
          if(res.saved){ stats.ok++; logBatch('✓ ' + (items[i].title || items[i].bvid) + ' · ' + res.summary); }
          else if(res.needLogin){ stats.needLogin++; logBatch('… ' + (items[i].title || items[i].bvid) + ' · 需要登录 B 站后才有字幕'); }
          else { stats.noSub++; logBatch('— ' + (items[i].title || items[i].bvid) + ' · 没有可用字幕'); }
        }catch(e){
          if(seq !== ST.batchSeq) return;
          stats.fail++; logBatch('✕ ' + (items[i].title || items[i].bvid) + ' · ' + ((e && e.message) || e));
        }
      }
      if(seq !== ST.batchSeq) return;
      var sum = '完成：成功 ' + stats.ok + ' 个 · 需要登录 ' + stats.needLogin +
        ' 个 · 无字幕 ' + stats.noSub + ' 个 · 失败 ' + stats.fail + ' 个';
      setBatchNow(sum);
      if(stats.needLogin > 0 && !ST.user && canLogin()){
        openModal('<div class="bili-mhd"><div class="bili-mt">批量导出文字稿</div><button class="bili-mx" data-mx="1" type="button">✕</button></div>' +
          '<div class="bili-batchnow">' + ee(sum) + '</div>' +
          '<div class="bili-batchlog">' + ee(ST.batchLog.join('\n')) + '</div>' +
          '<div class="bili-mbtns"><button class="bili-mbtn primary" type="button" data-login="batch">登录后再导出</button>' +
          '<button class="bili-mbtn" type="button" data-mx="1">关闭</button></div>' +
          '<div class="bili-loginNote">登录后会重新导出待看里的视频。</div>');
      }
    })();
  }

  /* ---------------- 播放器 ---------------- */
  function videoEl(){ return Q('#biliVideo'); }
  function hideSeekHint(){
    if(ST.swHintTimer){ clearTimeout(ST.swHintTimer); ST.swHintTimer = null; }
    var h = Q('#biliSeekHint'); if(h) h.hidden = true;
  }
  function seekHint(text, ms){
    var h = Q('#biliSeekHint'); if(!h) return;
    h.textContent = text; h.hidden = false;
    if(ST.swHintTimer) clearTimeout(ST.swHintTimer);
    ST.swHintTimer = setTimeout(function(){ h.hidden = true; ST.swHintTimer = null; }, ms || 900);
  }
  function swTarget(time0, dx, duration){
    var vd = videoEl();
    var w = Math.max(1, (vd ? vd.getBoundingClientRect().width : 360));
    var add = (dx / w) * 60;
    if(dx > 0 && add < 3) add = 3;
    if(dx < 0 && add > -3) add = -3;
    var dur = (isFinite(duration) ? duration : (vd ? vd.duration : 0)) || 0;
    var t = (Number(time0) || 0) + add;
    if(!isFinite(t)) t = 0;
    if(dur && t > dur - 0.2) t = dur - 0.2;
    if(t < 0) t = 0;
    return t;
  }
  function swStart(ev){
    ST.sw = null;
    if(ST.view !== 'play' || !ST.video) return;
    var vd = videoEl(); if(!vd) return;
    if(ev && ev.isPrimary === false) return;
    if(ev && ev.pointerType === 'mouse' && ev.button !== 0) return;
    var x = Number(ev && ev.clientX) || 0, y = Number(ev && ev.clientY) || 0;
    var r = vd.getBoundingClientRect();
    /* 底部是原生控制条，从那里开始的手势留给原生进度条 */
    if(y > r.bottom - 52 || y < r.top + 4) return;
    ST.sw = { x:x, y:y, t0:Date.now(), time0:Number(vd.currentTime) || 0,
      swiping:false, hold:false, dx:0, target:null };
  }
  function swMove(ev){
    var sw = ST.sw; if(!sw) return;
    var x = Number(ev && ev.clientX) || 0, y = Number(ev && ev.clientY) || 0;
    var dx = x - sw.x, dy = y - sw.y;
    if(!sw.swiping){
      if(sw.hold || ST.lpActive) return;
      if(Math.abs(dx) > 26 && Math.abs(dx) > Math.abs(dy) * 1.25){
        sw.swiping = true;
        if(ST.lpTimer){ clearTimeout(ST.lpTimer); ST.lpTimer = null; }
      } else return;
    }
    var vd = videoEl(); if(!vd) return;
    sw.dx = dx;
    sw.target = swTarget(sw.time0, dx, vd.duration);
    seekHint((dx >= 0 ? '快进至 ' : '快退至 ') + fmtSec(sw.target), 1000);
    if(ev && ev.cancelable){ try{ ev.preventDefault(); }catch(e){} }
  }
  function swEnd(ev, cancel){
    var sw = ST.sw; if(!sw) return;
    ST.sw = null;
    if(!sw.swiping || cancel) { hideSeekHint(); return; }
    var vd = videoEl(); if(!vd) return;
    var t = (typeof sw.target === 'number') ? sw.target : swTarget(sw.time0, sw.dx, vd.duration);
    try{ vd.currentTime = t; }catch(e){}
    if(ev && ev.cancelable){ try{ ev.preventDefault(); }catch(e){} }
    seekHint('已跳到 ' + fmtSec(t), 900);
  }
  function enterFs(){
    if(ST.view !== 'play' || !ST.video) return;
    try{ dashDiagLog('fs enter'); }catch(e){}
    ST.fs = true;
    var vw = Q('#biliVWrap'); if(vw) vw.classList.add('fs');
    var bar = Q('#biliFsBar'); if(bar) bar.hidden = false;
    closeFsNote();
    try{ if(window.Bili && typeof window.Bili.setWebFullscreen === 'function') window.Bili.setWebFullscreen(true); }catch(e){}
    try{ Q('#biliFsNoteBtn') && Q('#biliFsNoteBtn').focus(); }catch(e){}
  }
  function exitFs(){
    if(!ST.fs) return;
    try{ dashDiagLog('fs exit ' + String((new Error().stack || '')).split('\n').slice(1, 4).join(' | ')); }catch(e){}
    ST.fs = false;
    closeFsNote();
    var vw = Q('#biliVWrap'); if(vw) vw.classList.remove('fs');
    var bar = Q('#biliFsBar'); if(bar) bar.hidden = true;
    hideSeekHint();
    try{ if(window.Bili && typeof window.Bili.setWebFullscreen === 'function') window.Bili.setWebFullscreen(false); }catch(e){}
  }
  function openFsNote(){
    /* 关键词条固定在屏幕底部：不暂停视频，也不把视频顶走 */
    if(!ST.video || !ST.video.cid) return;
    var vd = videoEl(); if(!vd) return;
    ST.fsNoteWasPlaying = !vd.paused && !vd.ended;
    if(ST.fsNoteWasPlaying){ try{ vd.pause(); }catch(e){} }
    ST.fsNoteAt = Math.max(0, Math.floor(Number(vd.currentTime) || 0));
    var f = Q('#biliFsNoteForm'); if(!f) return;
    f.hidden = false;
    var vw = Q('#biliVWrap');
    if(vw){
      var h = f.offsetHeight || 84;
      vw.style.setProperty('--notebar-h', (h + 2) + 'px');
      vw.classList.add('note-open');
    }
    if(!ST.fs){
      var pv = Q('#biliPlayView');
      if(pv){ try{ pv.scrollTop = 0; }catch(e){} }
    }
    var t = Q('#biliFsNoteTime');
    if(t) t.textContent = '在 ' + fmtSec(ST.fsNoteAt) + ' 记关键词 · 只记几个字';
    var inp = Q('#biliFsNoteText');
    if(inp){
      inp.value = '';
      try{ inp.focus({preventScroll:true}); }catch(e){ try{ inp.focus(); }catch(x){} }
    }
  }
  function closeFsNote(resume){
    var f = Q('#biliFsNoteForm');
    if(f) f.hidden = true;
    var inp = Q('#biliFsNoteText'); if(inp){ inp.value = ''; try{ inp.blur(); }catch(e){} }
    var vw = Q('#biliVWrap');
    if(vw){ vw.classList.remove('note-open'); try{ vw.style.removeProperty('--notebar-h'); }catch(e){} }
    var was = ST.fsNoteWasPlaying; ST.fsNoteWasPlaying = false;
    if(resume && was){
      var vd = videoEl();
      if(vd){ try{ var p = vd.play(); if(p && p.catch) p.catch(function(){}); }catch(e){} }
    }
  }
  function saveFsNote(){
    if(!ST.video || !ST.video.cid) return;
    var inp = Q('#biliFsNoteText'); var txt = inp ? inp.value : '';
    var n = addKeywords(ST.fsNoteAt, txt);
    if(n){
      closeFsNote(true);
      tip('已记 ' + n + ' 个关键词 · ' + fmtSec(ST.fsNoteAt));
    }
  }
  window.__xwwEnterFullscreen = function(){ enterFs(); };
  window.__xwwExitFullscreen = function(){ exitFs(); return true; };
  window.__xwwToggleFullscreen = function(){ if(ST.fs) exitFs(); else enterFs(); return true; };

  /* 原生视频控件右下角的「全屏」走的是 WebView 自带全屏（视频在顶层，会把页面里的
     关键词条盖住）。这里把浏览器全屏退出，换成页面的全屏层：视频铺满，上面有
     「＋ 关键词 / 退出全屏」。即使已经在全屏也只进入、不切换，避免再点一下反而退出。 */
  function browserFsEl(){
    try{
      return document.fullscreenElement || document.webkitFullscreenElement || document.webkitCurrentFullScreenElement || null;
    }catch(e){ return null; }
  }
  function leaveBrowserFs(){
    try{
      if(document.exitFullscreen){ var p = document.exitFullscreen(); if(p && p.catch) p.catch(function(){}); }
      else if(document.webkitExitFullscreen){ document.webkitExitFullscreen(); }
    }catch(e){}
  }
  function xwwBrowserFsToOwn(){
    try{
      if(browserFsEl()) leaveBrowserFs();
      if(ST.view === 'play' && ST.video) enterFs();
    }catch(e){}
    return true;
  }
  window.__xwwBrowserFullscreen = xwwBrowserFsToOwn;
  try{
    document.addEventListener('fullscreenchange', function(){
      if(browserFsEl() && ST.view === 'play' && ST.video){
        leaveBrowserFs();
        enterFs();
      }
    });
    document.addEventListener('webkitfullscreenchange', function(){
      if(browserFsEl() && ST.view === 'play' && ST.video){
        leaveBrowserFs();
        enterFs();
      }
    });
    var vfs = videoEl();
    if(vfs && vfs.addEventListener){
      vfs.addEventListener('webkitbeginfullscreen', function(){
        if(ST.view === 'play' && ST.video){
          leaveBrowserFs();
          enterFs();
        }
      });
    }
  }catch(e){}
  function lpStop(restore){
    if(ST.lpTimer){ clearTimeout(ST.lpTimer); ST.lpTimer = null; }
    if(!ST.lpActive) return;
    ST.lpActive = false;
    var vd = videoEl(); if(vd){ try{ vd.playbackRate = ST.lpPrev || 1; }catch(e){} }
    var h = Q('#biliRateHint'); if(h) h.hidden = true;
  }
  function lpStart(ev){
    if(ST.view !== 'play' || !ST.video || !videoEl()) return;
    if(ST.lpTimer || ST.lpActive) return;
    if(ev && ev.button != null && ev.button !== 0) return;
    ST.lpX = Number(ev && ev.clientX) || 0;
    ST.lpY = Number(ev && ev.clientY) || 0;
    ST.lpTimer = setTimeout(function(){
      ST.lpTimer = null;
      if(ST.sw) ST.sw.hold = true;
      var vd = videoEl(); if(!vd) return;
      ST.lpPrev = Number(vd.playbackRate) || 1;
      var rate = Math.min(3, Math.max(2, ST.lpPrev * 2));
      ST.lpActive = true;
      try{ vd.playbackRate = rate; }catch(e){}
      var h = Q('#biliRateHint');
      if(h){ h.textContent = rate + 'x 快进中'; h.hidden = false; }
    }, 360);
  }
  function lpMove(ev){
    if(!ST.lpTimer && !ST.lpActive) return;
    if(Math.abs((Number(ev && ev.clientX) || 0) - ST.lpX) > 12 ||
       Math.abs((Number(ev && ev.clientY) || 0) - ST.lpY) > 12) lpStop(true);
  }
  function lpEnd(){ if(ST.lpTimer || ST.lpActive) lpStop(true); }
  function renderPlayerInfo(){
    var v = ST.video; if(!v) return;
    var t = Q('#biliVTitle'); if(t) t.textContent = v.title || v.bvid;
    var m = [], mt = Q('#biliVMeta');
    if(v.author) m.push(v.author);
    if(v.play) m.push(fmtCount(v.play) + ' 播放');
    if(v.durSec) m.push(fmtSec(v.durSec));
    if(v.pubdate) m.push(fmtDate(v.pubdate));
    if(mt){
      var mh = [];
      if(v.author) mh.push('<span class="who">' + ee(v.author) + '</span>');
      if(v.play) mh.push('<span>' + fmtCount(v.play) + ' 播放</span>');
      if(v.durSec) mh.push('<span>' + fmtSec(v.durSec) + '</span>');
      if(v.pubdate) mh.push('<span>' + fmtDate(v.pubdate) + '</span>');
      mt.innerHTML = mh.join('<span class="dot">·</span>');
    }
    var d = Q('#biliVDesc'), dm = Q('#biliVDescMore');
    if(d){
      if(v.desc){
        d.hidden = false; d.textContent = v.desc;
        if(v.desc.length > 60){ dm.hidden = false; dm.textContent = d.classList.contains('open') ? '收起简介' : '展开简介'; }
        else { dm.hidden = true; d.classList.remove('open'); }
      } else { d.hidden = true; d.textContent = ''; dm.hidden = true; }
    }
    var add = Q('#biliVAdd');
    if(add){ var on = isPicked(v.bvid); add.textContent = on ? '✓ 已选' : '＋ 待看'; add.classList.toggle('on', on); }
    ccUpdateButton();
  }
  function renderParts(){
    var box = Q('#biliPartsRow'); if(!box) return;
    if(!ST.parts || ST.parts.length <= 1){ box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    var cur = ST.parts[ST.partIdx] || ST.parts[0];
    var curLabel = 'P' + (cur.page || (ST.partIdx + 1)) + (cur.part ? (' ' + cur.part) : '');
    var html = '<button class="bili-partshead" type="button" data-parts-toggle="1">' +
      '<span class="bili-rowlabel">分P</span>' +
      '<span class="bili-partcur">当前 ' + ee(curLabel) + '</span>' +
      '<span class="bili-partschev">' + (ST.partsOpen ? '▾' : '▸') + '</span></button>';
    if(ST.partsOpen){
      html += '<div class="bili-partlist">' + ST.parts.map(function(p, i){
        return '<button class="bili-partrow' + (i === ST.partIdx ? ' on' : '') + '" type="button" data-part="' + i + '">' +
          '<span class="bili-partno">P' + (p.page || (i + 1)) + '</span>' +
          '<span class="bili-parttitle">' + ee(p.part || '') + '</span></button>';
      }).join('') + '</div>';
    }
    box.innerHTML = html;
  }
  function renderChapters(){
    var box = Q('#biliChaptersRow'); if(!box) return;
    if(!ST.chapters || !ST.chapters.length){ box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = '<div class="bili-rowlabel">章节</div><div class="bili-chipLine">' +
      ST.chapters.map(function(c, i){
        return '<button class="bili-vchip" type="button" data-ch="' + (Number(c.from) || 0) + '" title="' + ee(c.content) + '">' +
          '<span class="t">' + fmtSec(c.from) + '</span>' + ee(c.content) + '</button>';
      }).join('') + '</div>';
  }
  function renderQuality(){
    var box = Q('#biliQualityRow'); if(!box) return;
    if(!ST.qualityList || ST.qualityList.length <= 1){ box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = '<div class="bili-rowlabel">画质</div><div class="bili-chipLine">' +
      ST.qualityList.map(function(q){
        return '<button class="bili-vchip' + (String(q.qn) === String(ST.quality) ? ' on' : '') +
          '" type="button" data-qn="' + ee(q.qn) + '">' + ee(q.label) + '</button>';
      }).join('') + '</div>' +
      ((!ST.user && ST.qualityList.some(function(q){ return Number(q.qn) >= 80; }))
        ? '<div class="bili-qhint">1080P 高清需要先登录 B 站（不用大会员）；1080P 高码率 / 高帧率才需要大会员。</div>' : '');
  }
  function renderVNotes(){
    renderTimelineMarks();
    var box = Q('#biliVNotes'); if(!box) return;
    var nb = Q('#biliNotesBox');
    if(!ST.video || !ST.video.cid){ box.innerHTML = ''; if(nb) nb.hidden = true; return; }
    var key = groupKey(ST.video.bvid, ST.video.cid);
    var g = ST.notes[key];
    if(!noteHas(g)){ box.innerHTML = ''; if(nb) nb.hidden = true; return; }
    ensureMapForGroup(g);
    if(nb) nb.hidden = false;
    var rows = [];
    (g.items || []).forEach(function(it, idx){
      if(it.kind === 'kw' && Number(it.t) >= 0) rows.push({ it:it, idx:idx });
    });
    rows.sort(function(a,b){ return (Number(a.it.t) || 0) - (Number(b.it.t) || 0) || (a.idx - b.idx); });
    var html = '<div class="bili-vnotehead"><span class="bili-rowlabel">关键词</span>' +
      '<span class="bili-vnotehint">只记几个字，越想不起来越有效</span></div>';
    if(rows.length){
      html += '<div class="bili-vkeywords">' + rows.map(function(x){
        var it = x.it;
        return '<div class="bili-nrow"><button class="bili-ntime" type="button" data-vnt="' + it.t + '">' + fmtSec(it.t) + '</button>' +
          '<div class="bili-ntext">' + ee(it.text) + '</div>' +
          '<button class="bili-ndel" type="button" data-vndel="' + x.idx + '" aria-label="删除">✕</button></div>';
      }).join('') + '</div>';
    }
    box.innerHTML = html;
  }
  function renderNext(){
    var wrap = Q('#biliNextWrap'); if(!wrap) return;
    if(!ST.queue || ST.queue.length <= 1){ wrap.hidden = true; return; }
    wrap.hidden = false;
    var next = ST.queue[ST.qi + 1], prev = ST.queue[ST.qi - 1];
    Q('#biliPrevBtn').disabled = !prev;
    Q('#biliNextBtn').disabled = !next;
    Q('#biliNextTitle').textContent = next ? (next.title || next.bvid) : '已经是最后一个了';
    Q('#biliNextSub').textContent = '待看 ' + (ST.qi + 1) + ' / ' + ST.queue.length;
  }
  function openVideo(video, opts){
    opts = opts || {};
    if(!video || !video.bvid) return;
    if(opts.queue && opts.queue.length){
      ST.queue = opts.queue.slice();
      ST.qi = Math.max(0, Math.min(Number(opts.qi) || 0, ST.queue.length - 1));
    }else{
      var pi = pickedIndex(video.bvid);
      if(pi >= 0){ ST.queue = ST.picked.slice(); ST.qi = pi; }
      else { ST.queue = [copyVideo(video)]; ST.qi = 0; }
    }
    ST.video = copyVideo(video);
    ccReset('', false);
    ST.parts = []; ST.partIdx = 0; ST.partsOpen = true; ST.pv = null; ST.chapters = [];
    ST.qualityList = []; ST.quality = ''; ST.detail = null;
    ST.dashFailFor = '';
    if(ST.fs) exitFs();
    ST.sw = null; hideSeekHint();
    ST.view = 'play';
    lpEnd();
    dashReset();
    var vd = videoEl();
    if(vd){ try{ vd.pause(); vd.playbackRate = 1; vd.removeAttribute('src'); vd.load(); }catch(e){} }
    Q('#biliPlayView').hidden = false;
    Q('#biliBody').hidden = true; Q('#biliTabs').hidden = true;
    Q('#biliSearchWrap').hidden = true; Q('#biliBar').hidden = true; Q('#biliAcct').hidden = true;
    Q('#biliTitle').textContent = '正在看';
    Q('#biliSub').textContent = ST.video.title || ST.video.bvid;
    Q('#biliNoteForm').hidden = true; Q('#biliNoteText').value = ''; Q('#biliNoteTime').textContent = '';
    Q('#biliVDesc').hidden = true; Q('#biliVDesc').textContent = ''; Q('#biliVDesc').classList.remove('open'); Q('#biliVDescMore').hidden = true; Q('#biliVDescMore').textContent = '展开简介';
    Q('#biliQualityRow').hidden = true; Q('#biliQualityRow').innerHTML = '';
    Q('#biliPartsRow').hidden = true; Q('#biliPartsRow').innerHTML = '';
    Q('#biliChaptersRow').hidden = true; Q('#biliChaptersRow').innerHTML = '';
    Q('#biliVNotes').innerHTML = ''; var nb0 = Q('#biliNotesBox'); if(nb0) nb0.hidden = true;
    var load = Q('#biliVideoLoad'); load.hidden = false; load.textContent = '正在准备视频…';
    renderPlayerInfo(); renderParts(); renderVNotes(); renderNext();
    Q('#biliPlayView').scrollTop = 0;
    var seq = ++ST.playSeq;
    biliGet('https://api.bilibili.com/x/web-interface/view?bvid=' + encodeURIComponent(ST.video.bvid), 25000).then(function(t){
      if(seq !== ST.playSeq) return;
      var j; try{ j = JSON.parse(t); }catch(e){ throw new Error('B站返回格式不对'); }
      if(j.code !== 0) throw new Error(apiErr(j));
      var d = j.data || {};
      ST.detail = d;
      var v = ST.video;
      v.title = d.title || v.title || v.bvid;
      v.author = (d.owner && d.owner.name) || v.author || '';
      v.mid = (d.owner && d.owner.mid) || v.mid || 0;
      v.pic = normPic(d.pic) || v.pic || '';
      v.pubdate = Number(d.pubdate) || v.pubdate || 0;
      v.durSec = Number(d.duration) || 0;
      v.play = (d.stat && d.stat.view) || v.play || 0;
      v.desc = d.desc || '';
      v.aid = d.aid || v.aid || 0;
      ST.parts = (d.pages && d.pages.length) ? d.pages : [{ page:1, part:v.title, cid:d.cid, duration:v.durSec }];
      var idx = 0;
      if(opts.cid){
        for(var i = 0; i < ST.parts.length; i++) if(String(ST.parts[i].cid) === String(opts.cid)){ idx = i; break; }
      }
      ST.partIdx = idx;
      Q('#biliTitle').textContent = '正在看';
      Q('#biliSub').textContent = v.title || v.bvid;
      renderPlayerInfo(); renderParts();
      loadPart(idx, Number(opts.startTime) || 0, { playAfter: opts.playAfter !== false });
    }).catch(function(e){
      if(seq !== ST.playSeq) return;
      load.hidden = false;
      load.innerHTML = '视频信息读取失败：' + ee((e && e.message) || e) + '<br><button type="button" data-retryinfo="1">重试</button>';
    });
  }
  /* ---------------- DASH 播放（1080P 高清多是音视频分开的流） ----------------
     B 站 MP4 接口很多视频只给到 720P，1080P 高清只放在 DASH 里。
     这里把 DASH 的 video/audio 拼成一份 MPD，交给 dash.js 用 MSE 播。 */
  function dashReset(){
    var p = ST.dashPlayer;
    ST.dashPlayer = null;
    try{ if(ST.dashUrl) URL.revokeObjectURL(ST.dashUrl); }catch(e){}
    ST.dashUrl = '';
    if(p){
      try{ p.__xwwDead = true; }catch(e){}
      try{ p.reset(); }catch(e){}
    }
  }
  function mseCanPlay(mime, codecs){
    try{
      if(!window.MediaSource || typeof window.MediaSource.isTypeSupported !== 'function') return false;
      return window.MediaSource.isTypeSupported(mime + '; codecs="' + codecs + '"');
    }catch(e){ return false; }
  }
  function dashCodecKind(codecs){
    var c = String(codecs || '').toLowerCase();
    if(c.indexOf('avc1') === 0) return 'avc';
    if(c.indexOf('hev1') === 0 || c.indexOf('hvc1') === 0) return 'hevc';
    if(c.indexOf('av01') === 0) return 'av1';
    return '';
  }
  /* 从 playurl 的 dash 里按 qn 选出视频/音频的候选（视频按 H.264→AV1→H.265 排） */
  function dashPick(d, wantQn){
    var dash = d && d.dash;
    if(!dash || !dash.video || !dash.video.length || !dash.audio || !dash.audio.length) return null;
    if(!window.dashjs || typeof window.dashjs.MediaPlayer !== 'function') return null;
    try{
      window.__xwwDashRaw = dash.video.map(function(x){
        return { id:x.id, codecs:x.codecs, sb:!!x.segment_base,
          sup:mseCanPlay('video/mp4', String(x.codecs || '')),
          base:String(x.baseUrl || x.base_url || '').split('/')[2] || '' };
      });
    }catch(e){}
    var aq = d.accept_quality || [], ad = d.accept_description || [], lab = {}, i;
    for(i = 0; i < aq.length; i++) lab[String(aq[i])] = ad[i] || ('画质 ' + aq[i]);
    var byQ = {}, qs = [];
    for(i = 0; i < dash.video.length; i++){
      var r = dash.video[i];
      if(!r || !r.segment_base) continue;
      if(!dashCodecKind(r.codecs)) continue;
      if(!mseCanPlay('video/mp4', String(r.codecs || ''))) continue;
      var k = String(r.id);
      if(!byQ[k]){ byQ[k] = []; qs.push(Number(r.id)); }
      byQ[k].push(r);
    }
    if(!qs.length) return null;
    qs.sort(function(a,b){ return b - a; });
    var target = Number(wantQn) || 0, pickQ = 0;
    if(target && byQ[String(target)]) pickQ = target;
    if(!pickQ){
      for(i = 0; i < qs.length; i++) if(qs[i] <= 80){ pickQ = qs[i]; break; }
      if(!pickQ) pickQ = qs[0];
    }
    var order = { avc:0, av1:1, hevc:2 };
    var vCands = byQ[String(pickQ)].slice().sort(function(a,b){
      var ka = order[dashCodecKind(a.codecs)], kb = order[dashCodecKind(b.codecs)];
      if(ka === undefined) ka = 9;
      if(kb === undefined) kb = 9;
      if(ka !== kb) return ka - kb;
      return (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0);
    });
    var aCands = (dash.audio || []).filter(function(a){
      return a && /^mp4a/i.test(a.codecs || '') && a.segment_base &&
        mseCanPlay('audio/mp4', String(a.codecs || ''));
    });
    if(!aCands.length) return null;
    aCands.sort(function(a,b){ return (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0); });
    var list = qs.map(function(q){ return { qn:String(q), label:lab[String(q)] || ('画质 ' + q) }; });
    return { qn:pickQ, list:list, vCands:vCands, aCands:aCands };
  }
  /* 有些 CDN 节点会 403（比如高峰时的 upos 镜像），先探一下这个地址能不能用 */
  function probeMediaUrl(u){
    return new Promise(function(resolve){
      if(!u){ resolve(false); return; }
      var done = false, ctl = null, timer = null;
      var rec = null;
      try{
        rec = { u:String(u).split('/').slice(-1)[0].slice(0, 46), st:0, ok:false };
        if(window.__xwwProbes) window.__xwwProbes.push(rec);
      }catch(e){}
      function fin(ok){
        if(done) return; done = true;
        if(timer) clearTimeout(timer);
        try{ if(ctl) ctl.abort(); }catch(e){}
        if(rec) rec.ok = !!ok;
        resolve(!!ok);
      }
      try{
        if(window.AbortController) ctl = new AbortController();
        timer = setTimeout(function(){ fin(false); }, 4500);
        fetch(u, { method:'GET', headers:{ 'Range':'bytes=0-1' }, cache:'no-store', signal: ctl ? ctl.signal : undefined })
          .then(function(r){
            if(rec && r) rec.st = r.status;
            var ok = !!(r && (r.status === 200 || r.status === 206));
            try{ if(r && r.body && r.body.cancel) r.body.cancel(); }catch(e){}
            fin(ok);
          }).catch(function(){ fin(false); });
      }catch(e){ fin(false); }
    });
  }
  function dashCloneCand(c, url){
    var cc = {}; for(var key in c) cc[key] = c[key];
    cc.baseUrl = url; cc.base_url = url; cc._probeUrl = url;
    return cc;
  }
  /* 先试每个编码的主地址；主地址都不行，再看备份地址 */
  function dashFirstOk(cands){
    var i = 0;
    function firstBase(){
      if(i >= cands.length) return firstBackups();
      var c = cands[i++];
      var base = c.baseUrl || c.base_url || '';
      if(!base) return firstBase();
      return probeMediaUrl(base).then(function(ok){
        return ok ? dashCloneCand(c, base) : firstBase();
      });
    }
    function firstBackups(){
      var j = 0;
      function nextCand(){
        if(j >= cands.length) return Promise.resolve(null);
        var c = cands[j++];
        var base = c.baseUrl || c.base_url || '';
        var bk = c.backupUrl || c.backup_url || [];
        var k = 0;
        function nextBk(){
          if(k >= bk.length) return nextCand();
          var url = bk[k++];
          if(!url || url === base) return nextBk();
          return probeMediaUrl(url).then(function(ok){
            return ok ? dashCloneCand(c, url) : nextBk();
          });
        }
        return nextBk();
      }
      return nextCand();
    }
    return firstBase();
  }
  function dashDiagLog(msg){
    try{ if(window.Bili && typeof window.Bili.diag === 'function') window.Bili.diag(String(msg)); }catch(e){}
  }
  function dashDiagIndex(v){
    try{
      if(!v) return;
      var sb = v.segment_base || v.SegmentBase || {};
      var ir = sb.index_range || sb.indexRange;
      var url = v.baseUrl || v.base_url || '';
      if(!ir || !url) return;
      var tag = 'idx ' + String(v.codecs || '').split('.')[0] + ' ' + String(url).split('/')[2] + ' ' + ir;
      fetch(url, {method:'GET', headers:{Range:'bytes='+ir}, cache:'no-store'}).then(function(r){
        return r.arrayBuffer().then(function(ab){
          var b = new Uint8Array(ab), hx = '';
          for(var i = 0; i < 16 && i < b.length; i++) hx += ('0' + b[i].toString(16)).slice(-2);
          dashDiagLog(tag + ' fetch status=' + r.status + ' len=' + ab.byteLength + ' hex=' + hx);
        });
      }).catch(function(e){ dashDiagLog(tag + ' fetch err=' + (e && e.message || e)); });
      try{
        var x = new XMLHttpRequest();
        x.open('GET', url, true);
        x.responseType = 'arraybuffer';
        x.setRequestHeader('Range', 'bytes=' + ir);
        x.onload = function(){
          var len = x.response ? x.response.byteLength : -1;
          dashDiagLog(tag + ' xhr status=' + x.status + ' len=' + len);
        };
        x.onerror = function(){ dashDiagLog(tag + ' xhr error status=' + x.status); };
        x.ontimeout = function(){ dashDiagLog(tag + ' xhr timeout'); };
        x.send();
      }catch(e){ dashDiagLog(tag + ' xhr ex=' + (e && e.message || e)); }
    }catch(e){}
  }
  /* 同一条 playurl 里 CDN 分配会变：视频、音频分开探测；缺哪一路就再要一次 playurl 补齐，
     凑齐两路再拼 MPD。最多要 4 次，避免一直转圈。 */
  function dashLoadWithRetry(cid, reqQn, wantQn, seq){
    window.__xwwProbes = [];
    window.__xwwDashAttempts = [];
    var maxAttempts = 4;
    var vFound = null, aFound = null, vPick = null, vDur = 0;
    function attempt(n){
      return requestPlayurl(cid, reqQn, true).then(function(d){
        if(seq !== ST.partSeq) return null;
        var pick = dashPick(d, wantQn);
        if(!pick){
          window.__xwwDashInfo = { wantQn:wantQn, result:'no-codec' };
          return null;
        }
        var dur = Number(d && d.dash && d.dash.duration) ||
          ((Number(d && d.timelength) || 0) / 1000) || Number(ST.video && ST.video.durSec) || 0;
        window.__xwwDashAttempts.push({
          n:n, pickQ:pick.qn,
          v:pick.vCands.map(function(c){ return c.codecs.split('.')[0] + '@' + String(c.baseUrl || '').split('/')[2]; }),
          a:pick.aCands.map(function(c){ return c.id + '@' + String(c.baseUrl || '').split('/')[2]; })
        });
        var tasks = [];
        if(!vFound){
          tasks.push(dashFirstOk(pick.vCands).then(function(v){
            if(v && !vFound){ vFound = v; vPick = pick; vDur = dur; }
          }));
        }
        if(!aFound){
          tasks.push(dashFirstOk(pick.aCands).then(function(a){
            if(a && !aFound){ aFound = a; }
          }));
        }
        return Promise.all(tasks).then(function(){
          if(vFound && aFound){
            window.__xwwDashUrl = { v: vFound.baseUrl || vFound.base_url || '', a: aFound.baseUrl || aFound.base_url || '' };
            dashDiagIndex(vFound);
            window.__xwwDashInfo = {
              wantQn: wantQn, pickQ: vPick.qn, attempts: n + 1, result: 'ok',
              v: vFound.id + ' ' + vFound.codecs + ' ' + String(vFound.baseUrl || '').split('/')[2],
              a: aFound.id + ' ' + String(aFound.baseUrl || '').split('/')[2],
              vCands: vPick.vCands.map(function(c){ return {id:c.id, codecs:c.codecs, base:String(c.baseUrl || '').split('/')[2] || ''}; }),
              aCands: pick.aCands.map(function(c){ return {id:c.id, base:String(c.baseUrl || '').split('/')[2] || ''}; })
            };
            return { v:vFound, a:aFound, pick:vPick, dur:vDur || dur };
          }
          if(n + 1 >= maxAttempts){
            window.__xwwDashInfo = {
              wantQn: wantQn, pickQ: vPick ? vPick.qn : pick.qn, attempts: n + 1, result: 'no-preparable',
              vCands: vPick ? vPick.vCands.map(function(c){ return {id:c.id, codecs:c.codecs, base:String(c.baseUrl || '').split('/')[2] || ''}; }) : [],
              aCands: pick.aCands.map(function(c){ return {id:c.id, base:String(c.baseUrl || '').split('/')[2] || ''}; })
            };
            return null;
          }
          return new Promise(function(res){ setTimeout(res, 350); }).then(function(){
            if(seq !== ST.partSeq) return null;
            return attempt(n + 1);
          });
        });
      }, function(e){
        if(seq !== ST.partSeq) return null;
        if(n + 1 >= maxAttempts) throw e;
        return new Promise(function(res){ setTimeout(res, 450); }).then(function(){
          if(seq !== ST.partSeq) return null;
          return attempt(n + 1);
        });
      });
    }
    return attempt(0);
  }
  function dashMpd(v, a, dur){
    function esc(s){
      return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;')
        .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }
    var d = Math.max(1, Number(dur) || 1);
    var ds = (Math.round(d * 1000) / 1000).toFixed(3);
    var vs = v.segment_base || v.SegmentBase || {}, as = a.segment_base || a.SegmentBase || {};
    var vurl = v.baseUrl || v.base_url || '', aurl = a.baseUrl || a.base_url || '';
    return '<?xml version="1.0" encoding="UTF-8"?>'
      + '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" type="static" mediaPresentationDuration="PT' + ds + 'S" minBufferTime="PT1.5S">'
      + '<Period duration="PT' + ds + 'S">'
      + '<AdaptationSet contentType="video" mimeType="video/mp4" segmentAlignment="true" startWithSAP="1">'
      + '<Representation id="' + esc(v.id) + '" bandwidth="' + (Number(v.bandwidth) || 1) + '" width="' + (Number(v.width) || 0) + '" height="' + (Number(v.height) || 0) + '" codecs="' + esc(String(v.codecs || '')) + '">'
      + '<BaseURL>' + esc(vurl) + '</BaseURL>'
      + '<SegmentBase indexRange="' + esc(vs.index_range || vs.indexRange) + '"><Initialization range="' + esc(vs.initialization || vs.Initialization) + '"/></SegmentBase>'
      + '</Representation></AdaptationSet>'
      + '<AdaptationSet contentType="audio" mimeType="audio/mp4" segmentAlignment="true" startWithSAP="1">'
      + '<Representation id="' + esc(a.id) + '" bandwidth="' + (Number(a.bandwidth) || 1) + '" codecs="' + esc(String(a.codecs || '')) + '">'
      + '<BaseURL>' + esc(aurl) + '</BaseURL>'
      + '<SegmentBase indexRange="' + esc(as.index_range || as.indexRange) + '"><Initialization range="' + esc(as.initialization || as.Initialization) + '"/></SegmentBase>'
      + '</Representation></AdaptationSet>'
      + '</Period></MPD>';
  }
  function qualityLabelOf(list, qn){
    for(var i = 0; i < list.length; i++) if(String(list[i].qn) === String(qn)) return list[i].label;
    return '画质 ' + qn;
  }
  function qualityShortfall(wantQn, gotQn, gotLabel, cid, viaDash){
    var vd = videoEl();
    if(!(Number(wantQn) >= 80 && Number(gotQn) && Number(gotQn) < Number(wantQn))) return;
    if(!ST.user && canLogin()){
      tip('1080P 高清需要先登录 B 站（不用大会员）；1080P 高码率 / 高帧率才需要大会员。当前只拿到 ' + gotLabel);
      if(vd && !vd.paused){ try{ vd.pause(); }catch(e){} }
      openLoginModal(function(){ if(ST.video && String(ST.video.cid) === String(cid)) changeQuality(String(wantQn)); });
    }else if(!ST.user){
      tip('1080P 高清需要先登录 B 站（不用大会员）；1080P 高码率 / 高帧率才需要大会员。当前只拿到 ' + gotLabel);
    }else{
      tip('B站只返回了 ' + gotLabel + '；' + (Number(wantQn) === 80
        ? '1080P 高清流这次没拿到，已按可用画质播放'
        : '1080P 高码率 / 高帧率可能需要大会员') + '。');
    }
  }
  function applyDash(prep, cid, startTime, opts){
    opts = opts || {};
    var pick = prep && prep.pick, v = prep && prep.v, a = prep && prep.a;
    if(!pick || !v || !a) return false;
    var vd = videoEl(), load = Q('#biliVideoLoad');
    if(!vd || !load) return false;
    dashReset();
    ST.qualityList = pick.list;
    ST.quality = String(pick.qn);
    ST.segs = [];
    renderQuality();
    qualityShortfall(Number(opts.qn) || 0, pick.qn, qualityLabelOf(pick.list, pick.qn), cid, true);
    vd.poster = ST.video.pic || '';
    var mpd = dashMpd(v, a, prep.dur);
    var mpdUrl = URL.createObjectURL(new Blob([mpd], { type:'application/dash+xml' }));
    var player = window.dashjs.MediaPlayer().create();
    player.__xwwDead = false;
    ST.dashPlayer = player;
    ST.dashUrl = mpdUrl;
    try{
      player.updateSettings({ debug:{ logLevel:0 }, streaming:{ abr:{ enabled:false } } });
    }catch(e){}
    var done = false, seek = Math.max(0, Number(startTime) || 0), playAfter = (opts.playAfter !== false);
    function fallback(){
      if(done || player.__xwwDead) return;
      done = true;
      player.__xwwDead = true;
      if(ST.dashPlayer === player){ ST.dashPlayer = null; ST.dashUrl = ''; }
      try{ p_revoke(mpdUrl); }catch(e){}
      try{ player.reset(); }catch(e){}
      if(!ST.video || String(ST.video.cid) !== String(cid)) return;
      ST.dashFailFor = String(cid);
      tip('这个视频的 DASH 流播放失败，已切回 MP4（画质可能低一些）');
      loadPart(ST.partIdx, seek, { qn: opts.qn, keepPv: true, playAfter: playAfter, forceMp4: true });
    }
    function p_revoke(u){ try{ URL.revokeObjectURL(u); }catch(e){} }
    if(window.dashjs.MediaPlayer.events && window.dashjs.MediaPlayer.events.ERROR)
      player.on(window.dashjs.MediaPlayer.events.ERROR, function(e){
        try{
          var em = (e && e.error && (e.error.message || e.error.code)) || '';
          if(!em && e && e.error && e.error.errMsg) em = e.error.errMsg;
          window.__xwwDashErr = String(em || 'dash error');
        }catch(x){}
        fallback();
      });
    var evmeta = window.dashjs.MediaPlayer.events && (window.dashjs.MediaPlayer.events.PLAYBACK_METADATA_LOADED || window.dashjs.MediaPlayer.events.STREAM_INITIALIZED);
    if(evmeta){
      player.on(evmeta, function(){
        if(done || player.__xwwDead) return;
        try{ if(seek > 0.5 && (!isFinite(vd.duration) || seek < vd.duration - 1)) player.seek(seek); }catch(e){}
        try{ if(playAfter){ var p = vd.play(); if(p && p.catch) p.catch(function(){}); } }catch(e){}
      });
    }
    vd.onerror = null;
    vd.onloadedmetadata = function(){
      load.hidden = true;
      if(ST.cc && ST.cc.available && String(ST.cc.cid) === String(ST.video.cid)) ccSetTracksMode(!!ST.ccPref);
    };
    load.hidden = false; load.textContent = '正在准备视频（' + qualityLabelOf(pick.list, pick.qn) + '）…';
    try{ vd.removeAttribute('src'); vd.load(); }catch(e){}
    player.initialize(vd, mpdUrl, false);
    return true;
  }
  function requestPlayurl(cid, qn, dashMode){
    var u = 'https://api.bilibili.com/x/player/playurl?bvid=' + encodeURIComponent(ST.video.bvid) +
      '&cid=' + encodeURIComponent(cid) + '&qn=' + qn + (dashMode
        ? '&fnval=4048&fourk=1'
        : '&fnval=1&platform=html5&high_quality=1');
    return biliGet(u, 25000).then(function(t){
      var j; try{ j = JSON.parse(t); }catch(e){ throw new Error('B站返回格式不对'); }
      if(j.code !== 0) throw new Error(apiErr(j));
      return j.data || {};
    });
  }
  function biliSetDownloadName(){
    try{
      if(!window.Bili || typeof window.Bili.setDownloadName !== 'function' || !ST.video) return;
      var n = String(ST.video.title || ST.video.bvid || 'B站视频');
      if(Number(ST.video.pn) > 1) n += ' P' + ST.video.pn;
      if(ST.video.bvid) n += ' ' + ST.video.bvid;
      window.Bili.setDownloadName(n);
    }catch(e){}
  }
  function loadPart(idx, startTime, opts){
    opts = opts || {};
    if(idx < 0 || idx >= ST.parts.length) return;
    var p = ST.parts[idx]; ST.partIdx = idx;
    var cid = String(p.cid || '');
    if(!cid){ tip('没有拿到这个分P的 cid'); return; }
    ST.video.cid = cid; ST.video.pn = Number(p.page) || (idx + 1);
    biliSetDownloadName();
    if(!ST.cc || String(ST.cc.cid) !== String(cid)) ccReset(cid, true);
    var seq = ++ST.partSeq;
    dashReset();
    ST.sw = null; hideSeekHint();
    var vd = videoEl(); if(vd){ try{ vd.pause(); }catch(e){} }
    Q('#biliNoteForm').hidden = true; Q('#biliNoteText').value = '';
    var load = Q('#biliVideoLoad'); load.hidden = false; load.textContent = '正在准备视频…';
    renderParts(); renderVNotes(); renderNext();
    if(!opts.keepPv){ ST.chapters = []; Q('#biliChaptersRow').hidden = true; Q('#biliChaptersRow').innerHTML = ''; }
    Q('#biliQualityRow').hidden = true; Q('#biliQualityRow').innerHTML = '';
    Q('#biliNoteTime').textContent = '';
    var wantQn = Number(opts.qn) || 0;
    var useDash = !!ST.user && !!window.dashjs && !!window.MediaSource &&
      !opts.forceMp4 && String(ST.dashFailFor) !== String(cid);
    var reqQn = wantQn || (useDash ? 80 : 127);
    var preq;
    if(useDash){
      preq = dashLoadWithRetry(cid, reqQn, wantQn, seq).then(function(prep){
        if(seq !== ST.partSeq) return null;
        if(prep){
          var ok = false;
          try{ ok = applyDash(prep, cid, startTime, opts); }catch(e){ ok = false; }
          if(ok) return null;
        }
        return requestPlayurl(cid, reqQn, false);
      }, function(e){
        if(seq !== ST.partSeq) return null;
        return requestPlayurl(cid, reqQn, false);
      });
    }else{
      preq = requestPlayurl(cid, reqQn, false);
    }
    preq.then(function(d){
      if(seq !== ST.partSeq) return;
      if(d) applyPlayurl(d, cid, startTime, opts);
      if(!opts.keepPv) fetchPlayerV2(cid).then(function(pd){
        if(seq !== ST.partSeq) return;
        ST.pv = pd;
        ST.chapters = ((pd.view_points) || []).filter(function(x){ return x && x.content && Number(x.from) >= 0; });
        ST.chapters.sort(function(a,b){ return Number(a.from) - Number(b.from); });
        renderChapters();
        var gkc = groupKey(ST.video.bvid, cid);
        if(ST.notes[gkc]) applyGroupChapters(ST.notes[gkc], ST.chapters);
        if(ST.view === 'play') renderVNotes();
        if(ST.view === 'main' && ST.tab === 'notes') renderNotes();
        if(ST.ccPref && ST.cc && String(ST.cc.cid) === String(cid)) ccLoadFromPv(pd, cid, {auto:true});
      }).catch(function(){
        if(ST.cc && String(ST.cc.cid) === String(cid)){ ST.cc.loading = false; ST.cc.available = false; ccUpdateButton(); }
      });
    }).catch(function(e){
      if(seq !== ST.partSeq) return;
      if(ST.cc && String(ST.cc.cid) === String(cid)){ ST.cc.loading = false; ccUpdateButton(); }
      load.hidden = false;
      load.innerHTML = '播放地址获取失败：' + ee((e && e.message) || e) + '<br><button type="button" data-retrypart="1">重试</button>';
      if(vd){ try{ vd.removeAttribute('src'); vd.load(); }catch(x){} }
    });
  }
  function applyPlayurl(d, cid, startTime, opts){
    opts = opts || {};
    var segs = (d && d.durl) || [];
    var vd = videoEl(), load = Q('#biliVideoLoad');
    if(!segs.length){ load.hidden = false; load.innerHTML = '这个视频没有可播放的地址（可能受版权、登录或地区限制）'; return; }
    dashReset();
    var aq = d.accept_quality || [], ad = d.accept_description || [], list = [], i;
    for(i = 0; i < aq.length; i++) list.push({ qn:String(aq[i]), label:ad[i] || ('画质 ' + aq[i]) });
    ST.qualityList = list;
    ST.quality = String(d.quality || (list[0] && list[0].qn) || '');
    ST.segs = segs;
    renderQuality();
    var wantQn = Number(opts.qn) || 0, gotQn = Number(d.quality) || 0;
    qualityShortfall(wantQn, gotQn, qualityLabelOf(list, ST.quality), cid, false);
    vd.poster = ST.video.pic || '';
    try{ vd.src = segs[0].url; vd.load(); }catch(e){}
    load.hidden = false; load.textContent = '正在准备视频…';
    var seek = Number(startTime) || 0;
    var playAfter = (opts.playAfter !== false);
    vd.onloadedmetadata = function(){
      load.hidden = true;
      if(ST.cc && ST.cc.available && String(ST.cc.cid) === String(ST.video.cid)) ccSetTracksMode(!!ST.ccPref);
      try{ if(seek > 0 && isFinite(vd.duration) && seek < vd.duration - 1) vd.currentTime = seek; }catch(e){}
      if(playAfter){ try{ var p = vd.play(); if(p && p.catch) p.catch(function(){}); }catch(e){} }
      vd.onloadedmetadata = null;
    };
    vd.onerror = function(){
      load.hidden = false;
      load.innerHTML = '播放失败：地址可能过期了。<br><button type="button" data-retrypart="1">重试</button>';
    };
    if(segs.length > 1) tip('本视频分 ' + segs.length + ' 段，目前先播放第 1 段');
  }
  function changeQuality(qn){
    if(String(qn) === String(ST.quality)) return;
    ST.dashFailFor = '';
    var vd = videoEl(), t = vd ? vd.currentTime : 0, playing = vd ? (!vd.paused && !vd.ended) : false;
    loadPart(ST.partIdx, t, { qn:qn, keepPv:true, playAfter:playing });
  }
  function seekTo(t, play){
    var vd = videoEl(); if(!vd) return;
    try{
      vd.currentTime = Number(t) || 0;
      updateTranscriptHighlight(Number(t) || 0, true);
      if(play){ var p = vd.play(); if(p && p.catch) p.catch(function(){}); }
    }catch(e){}
  }
  function toggleDesc(){
    var d = Q('#biliVDesc'), dm = Q('#biliVDescMore');
    if(!d || d.hidden) return;
    var on = d.classList.toggle('open');
    if(dm) dm.textContent = on ? '收起简介' : '展开简介';
  }
  function openBiliExternal(){
    if(!ST.video) return;
    var u = 'https://www.bilibili.com/video/' + encodeURIComponent(ST.video.bvid);
    if(ST.video.pn && ST.video.pn > 1) u += '?p=' + ST.video.pn;
    if(window.Bili && typeof window.Bili.open === 'function'){ try{ window.Bili.open(u); return; }catch(e){} }
    try{ window.open(u, '_blank', 'noopener'); }catch(e){ tip('打开失败'); }
  }
  function openNoteForm(){
    /* 入口统一走底部关键词条：视频继续播放，不遮挡课程 */
    openFsNote();
  }
  function saveNoteForm(){
    if(!ST.video || !ST.video.cid){ tip('视频还没准备好'); return; }
    var txt = Q('#biliNoteText').value;
    var n = addKeywords(ST.noteAt, txt);
    if(n){
      Q('#biliNoteForm').hidden = true; Q('#biliNoteText').value = '';
      tip('已记 ' + n + ' 个关键词 · ' + fmtSec(ST.noteAt));
    }
  }
  function closeNoteForm(){
    Q('#biliNoteForm').hidden = true; Q('#biliNoteText').value = '';
    var t = Q('#biliNoteTime'); if(t) t.textContent = '';
  }
  function updateTranscriptHighlight(t, follow){
    var box = Q('#biliSubBox'); if(!box) return;
    var spans = box.querySelectorAll('.bili-tsent');
    if(!spans.length) return;
    var cur = Number(t) || 0, active = null, i;
    for(i = 0; i < spans.length; i++){
      var f = Number(spans[i].getAttribute('data-t')) || 0;
      if(f <= cur) active = spans[i]; else break;
    }
    for(i = 0; i < spans.length; i++) spans[i].classList.toggle('on', spans[i] === active);
    if(active && follow){
      var ar = active.getBoundingClientRect(), br = box.getBoundingClientRect();
      if(ar.bottom > br.bottom - 10) box.scrollTop += ar.bottom - br.bottom + 44;
    }
  }
  /* ---------------- 关键词进度条：标记、点击跳转 ---------------- */
  function renderTimelineMarks(){
    var bar = Q('#biliVMark'), dots = Q('#biliVMarkDots');
    if(!bar || !dots) return;
    var g = null;
    if(ST.video && ST.video.cid) g = ST.notes[groupKey(ST.video.bvid, ST.video.cid)];
    var items = [];
    if(g && g.items) items = g.items.filter(function(it){
      return it && it.kind !== 'chapter' && String(it.text || '').trim() && Number(it.t) >= 0;
    });
    var vd = videoEl();
    var dur = vd ? Number(vd.duration) : 0;
    if(!isFinite(dur) || dur <= 0) dur = Number(ST.video && ST.video.durSec) || 0;
    if(!vd || !items.length || !(dur > 0)){ bar.hidden = true; dots.innerHTML = ''; return; }
    var by = {}, list = [];
    items.forEach(function(it){
      var tt = Math.max(0, Number(it.t) || 0), key = String(Math.round(tt));
      if(!by[key]){ by[key] = { t:tt, texts:[] }; list.push(by[key]); }
      if(by[key].texts.indexOf(it.text) < 0) by[key].texts.push(it.text);
    });
    list.sort(function(a,b){ return a.t - b.t; });
    dots.innerHTML = list.map(function(x){
      var p = Math.max(0, Math.min(100, x.t / dur * 100));
      var txt = x.texts.join(' / '), short = txt.slice(0, 30);
      return '<button class="bili-vmarkdot" type="button" data-vmt="' + x.t + '" data-vmk="' + ee(short) +
        '" title="' + ee(txt + ' · ' + fmtSec(x.t)) + '" style="left:' + p.toFixed(2) + '%"></button>';
    }).join('');
    bar.hidden = false;
    updateTimelineFill();
  }
  function updateTimelineFill(){
    var fill = Q('#biliVMarkFill'), vd = videoEl();
    if(!fill) return;
    var d = vd ? Number(vd.duration) : 0, cur = vd ? Number(vd.currentTime) : 0;
    var p = (d > 0 && isFinite(d)) ? Math.max(0, Math.min(100, cur / d * 100)) : 0;
    fill.style.width = p.toFixed(2) + '%';
  }
  function seekToTime(t, label){
    var vd = videoEl(); if(!vd) return;
    var d = Number(vd.duration) || 0;
    t = Math.max(0, Number(t) || 0);
    if(d > 0 && t > d - 0.2) t = Math.max(0, d - 0.2);
    try{ vd.currentTime = t; }catch(e){}
    if(label) tip(label);
  }
  function onTime(){
    var vd = videoEl(); if(!vd) return;
    updateTimelineFill();
    updateTranscriptHighlight(vd.currentTime || 0, true);
    var form = Q('#biliNoteForm');
    if(form && form.hidden){
      var nt = Q('#biliNoteTime');
      if(nt) nt.textContent = '当前 ' + fmtSec(vd.currentTime || 0) + ' · 点「＋ 关键词」只记几个字';
    }
    if(ST.chapters && ST.chapters.length){
      var t = vd.currentTime || 0, cur = -1, i;
      for(i = 0; i < ST.chapters.length; i++){
        var from = Number(ST.chapters[i].from) || 0;
        var to = (i + 1 < ST.chapters.length) ? (Number(ST.chapters[i+1].from) || 0) : Infinity;
        if(t >= from && t < to){ cur = i; break; }
      }
      var chips = Q('#biliChaptersRow') ? Q('#biliChaptersRow').querySelectorAll('[data-ch]') : [];
      for(i = 0; i < chips.length; i++) chips[i].classList.toggle('cur', i === cur);
    }
  }

  /* ---------------- 进出页面 ---------------- */
  function leavePlayer(){
    if(ST.view !== 'play') return;
    if(ST.fs) exitFs();
    ST.sw = null; hideSeekHint();
    lpEnd();
    dashReset();
    var vd = videoEl();
    if(vd){ try{ vd.pause(); vd.playbackRate = 1; vd.removeAttribute('src'); vd.load(); }catch(e){} }
    ccReset('', false);
    ST.view = 'main'; ST.video = null; ST.parts = []; ST.pv = null; ST.chapters = [];
    ST.qualityList = []; ST.quality = ''; ST.detail = null;
    ST.partSeq++; ST.playSeq++;
    applyMainUI();
    if(ST.tab === 'picked') renderPicked(); else if(ST.tab === 'notes') renderNotes(); else syncRowSelection();
  }
  function openMapLibrary(){
    openPage({noGuide:true});
    setTab('notes');
  }
  function openPage(opts){
    opts = opts || {};
    try{ if(typeof closeSheets === 'function') closeSheets(); }catch(e){}
    PAGE_EL.classList.add('on');
    if(ST.view !== 'main') ST.view = 'main';
    if(NO_BILI){
      ST.tab = 'notes'; ST.booted = true;
      applyMainUI();
      renderNotes();
      return;
    }
    applyMainUI();
    Q('#biliAcct').hidden = false;
    if(!ST.booted){
      ST.booted = true;
      var last = loadJ(KEYS.last, null);
      if(last && last.q){
        ST.q = last.q; Q('#biliQ').value = last.q; updateQClear();
        if(ST.searchMode === 'topic') fetchTopicSearch(1, true);
        else if(ST.searchMode === 'user') fetchUserSearch(1, true);
        else fetchSearch(1, true);
      } else { ST.q = ''; updateQClear(); renderResults(); }
      if(ST.tab === 'picked') renderPicked();
      else if(ST.tab === 'notes') renderNotes();
      refreshLogin();
    }else if(ST.tab === 'search' && !ST.q){
      renderResults();
    }
    if(!opts.noGuide) maybeShowNetGuide();
  }
  function closePage(){
    if(ST.modalOpen) closeModal();
    if(ST.view === 'play') leavePlayer();
    var vd = videoEl(); if(vd){ try{ vd.pause(); }catch(e){} }
    PAGE_EL.classList.remove('on');
    saveUI();
  }
  function back(){
    if(ST.modalOpen){ closeModal(); return; }
    if(ST.view === 'play'){ leavePlayer(); return; }
    closePage();
  }

  /* ---------------- 点击事件 ---------------- */
  function goFollowGuide(){
    ST.searchDirty = false;
    ST.q = ''; if(Q('#biliQ')) Q('#biliQ').value = '';
    updateQClear(); saveJ(KEYS.last, { q:'' });
    ST.author = null; ST.authorFrom = null; resetAuthorView();
    setTab('search');
    setSearchMode('user');
    try{ var q = Q('#biliQ'); if(q) q.focus(); }catch(e){}
  }
  function mainClick(ev){
    if(ST.modalOpen) return;
    var t = ev.target; if(!t || !t.closest) return;
    var vmk = t.closest('.bili-vmarkdot');
    if(vmk){
      var vmt = Number(vmk.getAttribute('data-vmt')) || 0;
      seekToTime(vmt, '跳到 ' + fmtSec(vmt) + ' · ' + (vmk.getAttribute('data-vmk') || '关键词'));
      return;
    }
    var vtr = t.closest('#biliVMarkTrack');
    if(vtr){
      var vdv = videoEl();
      if(vdv){
        var rr = vtr.getBoundingClientRect();
        var frac = (ev.clientX - rr.left) / Math.max(1, rr.width);
        var durv = Number(vdv.duration) || 0;
        if(durv > 0) seekToTime(Math.max(0, Math.min(1, frac)) * durv);
      }
      return;
    }
    if(t.closest('#biliBack')){ back(); return; }
    if(t.closest('#biliFsExit')){ exitFs(); return; }
    if(t.closest('#biliFsNoteBtn')){ openFsNote(); return; }
    if(t.closest('#biliFsNoteSave')){ saveFsNote(); return; }
    if(t.closest('#biliFsNoteCancel')){ closeFsNote(true); return; }
    if(t.closest('#biliAcct')){ openAccount(); return; }
    if(t.closest('#biliGuide')){
      var gv = videoEl(); if(gv && !gv.paused){ try{ gv.pause(); }catch(e){} }
      showNetGuide(isUniMode() ? '大学怎么听网课' : '怎么听网课'); return;
    }
    if(t.closest('#biliGo')){ searchNow(Q('#biliQ').value, true); return; }
    if(t.closest('#biliAuthorGo')){ submitAuthorSearch(); return; }
    if(t.closest('#biliAuthorClear')){ clearAuthorFilters(); return; }
    var acat = t.closest('[data-acat]');
    if(acat){
      var ak = acat.dataset.acat;
      if(ak === 'all') selectAuthorChip('all', '', '');
      else selectAuthorChip(ak, acat.dataset.acaid || '', acat.dataset.acaname || '');
      return;
    }
    if(t.closest('[data-acats-more]')){ openAuthorCollectionsModal(); return; }
    var sm = t.closest('[data-smode]');
    if(sm){ setSearchMode(sm.dataset.smode); return; }
    if(t.closest('[data-uaback]')){ backFromAuthor(); return; }
    var fbtn = t.closest('[data-follow]');
    if(fbtn){
      var ft = followTargetByMid(fbtn.dataset.follow);
      if(ft) toggleFollow(ft);
      return;
    }
    var fopen = t.closest('[data-followopen]');
    if(fopen){
      var fu = followedById(fopen.dataset.followopen);
      if(fu) openAuthorVideos(fu, { mode:'picked', smode:ST.searchMode, q:ST.q });
      return;
    }
    if(t.closest('[data-follow-guide]')){ goFollowGuide(); return; }
    var uidRow = t.closest('[data-uidx]');
    if(uidRow){
      var uu = ST.results[Number(uidRow.dataset.uidx)];
      if(uu) openAuthorVideos(uu, { mode:ST.searchMode, q:ST.q });
      return;
    }
    var authorLink = t.closest('[data-author]');
    if(authorLink){
      openAuthorVideos({ mid:authorLink.dataset.author || '', uname:authorLink.dataset.aname || '', face:authorLink.dataset.aface || '' },
        { mode:ST.searchMode, q:ST.q });
      return;
    }
    var tPick = t.closest('[data-topic-select]');
    if(tPick){ toggleTopicPick(tPick.dataset.topicSelect); return; }
    var tClear = t.closest('[data-topic-clear]');
    if(tClear){ ST.topic.picked = {}; updateTopicBar(); return; }
    var tFocus = t.closest('[data-topic-focus]');
    if(tFocus){
      if(topicSelectedKeys().length){
        ST.topic.focus = true; ST.resultsKind = 'video';
        var tfp = Q('#biliPaneSearch'); if(tfp) tfp.scrollTop = 0;
        renderResults();
      }
      return;
    }
    var tBack = t.closest('[data-topic-back]');
    if(tBack){
      ST.topic.focus = false; ST.results = ST.topic.recs; ST.resultsKind = 'topic';
      var tbp = Q('#biliPaneSearch'); if(tbp) tbp.scrollTop = 0;
      renderResults(); return;
    }
    var tPlay = t.closest('[data-topic-play]');
    if(tPlay){ var tvv = topicFindVideo(tPlay.dataset.topicPlay); if(tvv) openVideo(tvv, {}); return; }
    var tAdd = t.closest('[data-topic-add]');
    if(tAdd){
      var tvv2 = topicFindVideo(tAdd.dataset.topicAdd);
      if(tvv2){
        togglePick(tvv2, null);
        var on2 = isPicked(tvv2.bvid);
        tAdd.textContent = on2 ? '✓' : '＋';
        tAdd.classList.toggle('on', on2);
      }
      return;
    }
    var tExp = t.closest('[data-topic-expand]');
    if(tExp){
      var ek = tExp.dataset.topicExpand;
      if(!ST.topic.expanded) ST.topic.expanded = {};
      ST.topic.expanded[ek] = !ST.topic.expanded[ek];
      var ep = Q('#biliPaneSearch'), etop = ep ? ep.scrollTop : 0;
      renderResults();
      if(ep) ep.scrollTop = etop;
      return;
    }
    var tOpen = t.closest('[data-topic-open]');
    if(tOpen){
      var trr = topicFindRec(tOpen.dataset.topicOpen);
      if(trr) openAuthorVideos(trr, { mode:'topic', q:ST.q, smode:'topic' }, ST.q);
      return;
    }
    if(t.closest('#biliQClear')){
      Q('#biliQ').value = ''; ST.q = ''; ST.author = null; ST.authorFrom = null;
      ST.results = []; ST.seen = {}; ST.filtered = 0; ST.errorMsg = '';
      ST.page = 1; ST.hasMore = true; ST.loading = false; ST.searchSeq++;
      ST.topic.focus = false; ST.topic.recs = []; ST.topic.videos = []; ST.topic.picked = {}; ST.topic.expanded = {};
      ST.searchDirty = false;
      ST.resultsKind = ST.searchMode === 'user' ? 'user' : (ST.searchMode === 'topic' ? 'topic' : 'video');
      saveJ(KEYS.last, {q:''});
      updateQClear(); renderResults(); updateChrome(); return;
    }
    var tab = t.closest('[data-tab]');
    if(tab){ setTab(tab.dataset.tab); return; }
    if(t.closest('#biliFilterToggle')){ toggleFilterBox(); return; }
    var catBtn = t.closest('[data-cat]');
    if(catBtn){
      ST.cat = catBtn.dataset.cat || '';
      ensureCatValid(); saveUI(); renderPicked(); updateChrome();
      return;
    }
    var fk = t.closest('[data-fk]');
    if(fk){
      var k = fk.dataset.fk;
      ST.filterPanel = (ST.filterPanel === k ? '' : k);
      renderFilters();
      return;
    }
    var fo = t.closest('[data-fopt]');
    if(fo){
      if(ST.filterPanel && FILTDEF[ST.filterPanel]){
        ST.filters[ST.filterPanel] = fo.dataset.fopt; ST.filterPanel = '';
        saveFilters(); renderFilters(); if(ST.q) fetchSearch(1, true);
      }
      return;
    }
    if(t.closest('#biliMore')){ fetchMoreResults(); return; }
    var qs = t.closest('[data-qs]');
    if(qs){ var q = qs.dataset.qs; Q('#biliQ').value = q; searchNow(q, true); return; }
    if(t.closest('[data-method]')){ showMethod(); return; }
    var retry = t.closest('[data-retry]');
    if(retry){ if(ST.q) retrySearch(); else renderResults(); return; }
    var off = t.closest('[data-play]');
    if(off){
      var row = off.closest('.bili-row');
      if(row){ var idx = Number(row.dataset.i); if(ST.results[idx]) openVideo(ST.results[idx], {}); }
      return;
    }
    var srow = t.closest('.bili-row[data-bv]');
    if(srow){ var i2 = Number(srow.dataset.i); var v2 = ST.results[i2]; if(v2) togglePick(v2, srow); return; }
    var mv = t.closest('[data-mv]');
    if(mv){
      var pi = Number(mv.dataset.pi2), to = pi + Number(mv.dataset.mv);
      if(to >= 0 && to < ST.picked.length){ var tmp = ST.picked[pi]; ST.picked[pi] = ST.picked[to]; ST.picked[to] = tmp; savePicked(); renderPicked(); updateChrome(); }
      return;
    }
    var rm = t.closest('[data-rm]');
    if(rm){
      var pi2 = Number(rm.dataset.pi2);
      if(pi2 >= 0 && pi2 < ST.picked.length){ ST.picked.splice(pi2, 1); savePicked(); renderPicked(); updateChrome(); }
      return;
    }
    var moveBtn = t.closest('[data-move]');
    if(moveBtn){ openCatPicker(Number(moveBtn.dataset.move)); return; }
    var prow = t.closest('.bili-row[data-pi]');
    if(prow){ playPicked(Number(prow.dataset.vi)); return; }
    if(t.closest('#biliBarClear')){
      var scopeClear = (ST.tab === 'picked' && ST.cat !== '__all');
      var label = scopeClear ? (ST.cat === '__none' ? '未分类' : ('「' + ST.cat + '」分类')) : '待看';
      if(confirm('清空' + label + '？')){
        if(scopeClear){
          ST.picked = ST.picked.filter(function(v){
            return !(ST.cat === '__none' ? !v.cat : String(v.cat || '') === ST.cat);
          });
        } else ST.picked = [];
        savePicked(); ensureCatValid(); saveUI(); renderPicked(); updateChrome();
      }
      return;
    }
    if(t.closest('#biliStart')){ startBarQueue(); return; }
    if(t.closest('[data-batch]')){ batchBegin(); return; }
    if(t.closest('[data-newmap]')){ createLocalMap(); return; }
    if(t.closest('[data-cardundo]')){ undoDeleteMapCard(); return; }
    var mapdel = t.closest('[data-mapdel]');
    if(mapdel){ deleteMapCard(mapdel.getAttribute('data-mapdel')); return; }
    var mcardexp = t.closest('[data-mapexport]');
    if(mcardexp){ exportMapCard(mcardexp.getAttribute('data-mapexport')); return; }
    var mcourse = t.closest('[data-mapcourse]');
    if(mcourse){
      var ck = mcourse.getAttribute('data-mapcourse'), cg = ST.notes[ck];
      if(cg && cg.bvid && cg.bvid !== 'local'){
        openVideo({ bvid:cg.bvid, title:cg.title || cg.rootText || cg.bvid, author:cg.author || '', pic:cg.pic || '' }, { cid:cg.cid });
      }
      return;
    }
    var mopen = t.closest('[data-mapopen]');
    if(mopen){ openMapEditor(mopen.dataset.mapopen); return; }
    var nk = t.closest('[data-nk]');
    if(nk){
      var key = nk.dataset.nk, ni = Number(nk.dataset.ni), g = ST.notes[key];
      if(g && g.items && g.items[ni]) openVideo({ bvid:g.bvid, title:g.title, author:g.author, pic:g.pic }, { cid:g.cid, startTime:g.items[ni].t });
      return;
    }
    var ndk = t.closest('[data-ndk]');
    if(ndk){ deleteNote(ndk.dataset.ndk, Number(ndk.dataset.ndi)); return; }
    var qn = t.closest('[data-qn]');
    if(qn){ changeQuality(qn.dataset.qn); return; }
    if(t.closest('[data-parts-toggle]')){ ST.partsOpen = !ST.partsOpen; renderParts(); return; }
    var part = t.closest('[data-part]');
    if(part){ var pi3 = Number(part.dataset.part); if(pi3 !== ST.partIdx) loadPart(pi3, 0, {}); return; }
    var ch = t.closest('[data-ch]');
    if(ch){ seekTo(Number(ch.dataset.ch) || 0, true); return; }
    if(t.closest('#biliNoteAdd')){ openNoteForm(); return; }
    if(t.closest('#biliNoteSave')){ saveNoteForm(); return; }
    if(t.closest('#biliNoteCancel')){ closeNoteForm(); return; }
    var vnt = t.closest('[data-vnt]');
    if(vnt){ seekTo(Number(vnt.dataset.vnt) || 0, true); return; }
    var vnd = t.closest('[data-vndel]');
    if(vnd){ if(ST.video && ST.video.cid) deleteNote(groupKey(ST.video.bvid, ST.video.cid), Number(vnd.dataset.vndel)); return; }
    if(t.closest('#biliVAdd')){ if(ST.video){ togglePick(ST.video, null); renderPlayerInfo(); } return; }
    if(t.closest('#biliVCC')){ ccToggle(); return; }
    if(t.closest('#biliVTranscript')){ openTranscript(); return; }
    if(t.closest('#biliVFlash')){ openFlashbackModal(); return; }
    if(t.closest('#biliVMap')){
      if(!ST.video || !ST.video.cid) return;
      var gpm = ensureNoteGroup();
      if(gpm) openMapEditor(groupKey(ST.video.bvid, ST.video.cid));
      return;
    }
    if(t.closest('#biliVOpen')){ openBiliExternal(); return; }
    if(t.closest('#biliNextBtn')){ if(ST.qi < ST.queue.length - 1) openVideo(ST.queue[ST.qi + 1], { queue:ST.queue, qi:ST.qi + 1 }); return; }
    if(t.closest('#biliPrevBtn')){ if(ST.qi > 0) openVideo(ST.queue[ST.qi - 1], { queue:ST.queue, qi:ST.qi - 1 }); return; }
    if(t.closest('#biliVDesc') || t.closest('#biliVDescMore')){ toggleDesc(); return; }
    if(t.closest('[data-retryinfo]')){ if(ST.video) openVideo(ST.video, { queue:ST.queue, qi:ST.qi }); return; }
    if(t.closest('[data-retrypart]')){ var vx = videoEl(); loadPart(ST.partIdx, vx ? vx.currentTime : 0, { keepPv:true }); return; }
  }
  function modalClick(ev){
    if(!ST.modalOpen) return;
    ev.stopPropagation();
    var t = ev.target; if(!t || !t.closest) return;
    if(t === Q('#biliModal')){ closeModal(); return; }
    if(t.closest('[data-mx]')){ closeModal(); return; }
    var acoll = t.closest('[data-acollkind]');
    if(acoll){
      selectAuthorCollection(acoll.dataset.acollkind, acoll.dataset.acollid || '', acoll.dataset.acollname || '');
      return;
    }
    if(t.closest('[data-acolmore]')){ fetchAuthorCollections(false); renderAuthorCollectionsModal(); return; }
    if(t.closest('[data-acolretry]')){ fetchAuthorCollections(true); renderAuthorCollectionsModal(); return; }
    if(t.closest('#biliQrRefresh')){ startQr(); return; }
    if(t.closest('[data-flashstart]')){ startFlash(); return; }
    if(t.closest('[data-flashdone]')){ finishFlash(); return; }
    if(t.closest('[data-flowfocus]')){ focusFlowEditor(); return; }
    var cp = t.closest('[data-catpick]');
    if(cp){ setPickedCat(ST.catPickIdx, ST.catPickOpts[Number(cp.dataset.catpick)] || ''); return; }
    if(t.closest('[data-catnew]')){
      var cinp = Q('#biliCatNew');
      var cname = cinp ? cinp.value.trim() : '';
      if(!cname){ tip('输入新分类名'); return; }
      setPickedCat(ST.catPickIdx, cname);
      return;
    }
    if(t.closest('[data-logout]')){ logout(); return; }
    var lg = t.closest('[data-login]');
    if(lg){
      var mode = lg.dataset.login;
      openLoginModal(function(){ if(mode === 'batch') startBatch(); else openTranscript(); });
      return;
    }
    if(t.closest('[data-batchgo]')){ startBatch(); return; }
    if(t.closest('[data-aifind]')){ runAiFind(Q('#biliSubSearch') ? Q('#biliSubSearch').value : ''); return; }
    var ar = t.closest('[data-air]');
    if(ar){
      var ai = Number(ar.dataset.air), rr = ST.aiResults[ai];
      if(rr){ closeModal(); seekTo(rr.from, true); }
      return;
    }
    if(t.closest('[data-exporttoggle]')){
      var em = Q('#biliExportMenu');
      if(em) em.hidden = !em.hidden;
      return;
    }
    var sl = t.closest('[data-sublang]');
    if(sl){ loadTrack(ST.subSeq, Number(sl.dataset.sublang)); return; }
    var tsen = t.closest('[data-tsent]');
    if(tsen){ seekTo(Number(tsen.dataset.t) || 0, true); return; }
    var st = t.closest('[data-subt]');
    if(st){ seekTo(Number(st.dataset.subt) || 0, true); return; }
    if(t.closest('[data-subcopy]')){ if(ST.sub) copyText(transcriptText('txt')); return; }
    var sv = t.closest('[data-subsave]');
    if(sv){
      if(!ST.sub || !ST.video) return;
      var kind = sv.dataset.subsave;
      var ext = kind === 'srt' ? '.srt' : (kind === 'vtt' ? '.vtt' : (kind === 'md' ? '.md' : '.txt'));
      var nm = (ST.video.title || ST.video.bvid) + '_' + (ST.sub.langDoc || '字幕') + ext;
      saveTextFile(safeName(nm), transcriptText(kind));
      var em2 = Q('#biliExportMenu'); if(em2) em2.hidden = true;
      return;
    }
  }

  /* ---------------- 初始化 ---------------- */
  function init(){
    var navBtn = document.getElementById('btnBili');
    if(navBtn) navBtn.addEventListener('click', function(){ ST.tab = 'search'; openPage(); });
    var navMapBtn = document.getElementById('btnMapHome');
    if(navMapBtn) navMapBtn.addEventListener('click', openMapLibrary);
    PAGE_EL.addEventListener('click', mainClick);
    Q('#biliModal').addEventListener('click', modalClick);
    var mapViewEl = Q('#biliMapView');
    if(mapViewEl){
      mapViewEl.addEventListener('pointerdown', mapPointerDown, true);
      mapViewEl.addEventListener('click', mapClick);
      var mapModeBtn = Q('#biliMapViewMode');
      if(mapModeBtn) mapModeBtn.addEventListener('click', function(ev){ ev.stopPropagation(); mapToggleMode(); });
      mapViewEl.addEventListener('keydown', mapEditKey);
      mapViewEl.addEventListener('focusout', mapEditBlur);
    }
    var mapCanvasEl = Q('#biliMapCanvas');
    if(mapCanvasEl){
      mapCanvasEl.addEventListener('pointerdown', mapPointerStart);
      mapCanvasEl.addEventListener('click', mapSwallowClick, true);
      mapCanvasEl.addEventListener('wheel', mapWheel, {passive:false});
      mapCanvasEl.addEventListener('load', function(ev){ if(ev.target && ev.target.tagName === 'IMG') drawMapLinks(); }, true);
    }
    window.addEventListener('pointermove', mapPointerMove);
    window.addEventListener('pointerup', mapPointerEnd);
    window.addEventListener('pointercancel', mapPointerEnd);
    Q('#biliQ').addEventListener('input', updateQClear);
    PAGE_EL.addEventListener('input', function(ev){
      var el = ev.target;
      if(el && el.id === 'biliAuthorQ' && ST.authorView) ST.authorView.draft = el.value;
    });
    PAGE_EL.addEventListener('keydown', function(ev){
      if(ev.target && ev.target.id === 'biliAuthorQ' && ev.key === 'Enter' && !ev.isComposing){
        ev.preventDefault(); submitAuthorSearch();
      }
    });
    Q('#biliQ').addEventListener('keydown', function(ev){
      if(ev.key === 'Enter' && !ev.isComposing){ ev.preventDefault(); searchNow(Q('#biliQ').value, true); }
    });
    Q('#biliNoteText').addEventListener('keydown', function(ev){
      if(ev.key === 'Enter' && !ev.isComposing){ ev.preventDefault(); saveNoteForm(); }
    });
    Q('#biliModal').addEventListener('input', function(ev){
      if(ev.target && ev.target.id === 'biliSubSearch'){
        ST.subQuery = ev.target.value.trim();
        resetAiState();
        renderSubLines();
      }
    });
    Q('#biliModal').addEventListener('keydown', function(ev){
      if(ev.target && ev.target.id === 'biliCatNew' && ev.key === 'Enter' && !ev.isComposing){
        ev.preventDefault();
        var v = ev.target.value.trim();
        if(v) setPickedCat(ST.catPickIdx, v);
      }
    });
    var vd = videoEl();
    if(vd){
      vd.addEventListener('timeupdate', onTime); vd.addEventListener('ended', onVideoEnded);
      vd.addEventListener('loadedmetadata', renderTimelineMarks);
      vd.addEventListener('durationchange', renderTimelineMarks);
      vd.addEventListener('pointerdown', lpStart); vd.addEventListener('pointermove', lpMove);
      vd.addEventListener('pointerup', lpEnd); vd.addEventListener('pointercancel', lpEnd);
      vd.addEventListener('pointerleave', lpEnd);
      vd.addEventListener('pointerdown', swStart); vd.addEventListener('pointermove', swMove);
      vd.addEventListener('pointerup', swEnd); vd.addEventListener('pointerleave', swEnd);
      vd.addEventListener('pointercancel', function(ev){ swEnd(ev, true); });
      vd.addEventListener('contextmenu', function(ev){ ev.preventDefault(); });
      if(vd.textTracks && vd.textTracks.addEventListener) vd.textTracks.addEventListener('change', ccHandleTrackChange);
    }
    window.addEventListener('pointerup', lpEnd);
    window.addEventListener('pointercancel', lpEnd);
    window.addEventListener('pointerup', swEnd);
    var fsn = Q('#biliFsNoteText');
    if(fsn) fsn.addEventListener('keydown', function(ev){
      if(ev.key === 'Enter' && !ev.isComposing){ ev.preventDefault(); saveFsNote(); }
    });
    renderSearchModes();
    renderFilters();
    renderResults();
    updateChrome();
    updateAcct();
    applyMainUI();
    updateQClear();
  }
  init();
})();
