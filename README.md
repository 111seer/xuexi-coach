# 学习教练

面向高中生的**元学习**指导应用：只讲怎么学，不替你解题。

- 119 篇学习指导内容（心态 / 方法 / 习惯 / 规划 / 误区），可检索
- 学习诊断：23 题事实问卷 + 36 条规划清单，输出定位、规划做法、误区改正、分段方法
- 接自己的大模型 API（OpenAI 兼容），精准模式会先检索资料再回答，并标出依据
- 500 条古诗文金句，开屏轮播
- 纯前端，无后端、无账号、无埋点；API Key 只存在你自己的浏览器里

## 安装

| 设备 | 方式 |
|---|---|
| iPhone / iPad | Safari 打开 → 分享 → 添加到主屏幕 |
| 安卓 | Chrome 打开 → 菜单 → 安装应用 / 添加到主屏幕 |
| 电脑 | Chrome / Edge 打开，地址栏右侧「安装」 |

## 自己部署

```sh
git clone https://github.com/<你>/xuexi-coach
cd xuexi-coach
python3 -m http.server 8123      # 本地预览
```

放到任意静态托管（GitHub Pages / Cloudflare Pages / 自己的服务器）即可，没有构建步骤。

## 发版与更新提示

```sh
python3 tools/release.py 1.2.0 "改了什么"
git add -A && git commit -m "v1.2.0" && git push
```

页面每 5 分钟（以及每次切回前台）读一次 `version.json`；版本号变了，用户顶部会看到
「新版本 1.2.0 · 立即更新」，点一下刷新到新版。

## 结构

```
index.html            界面（内联样式与逻辑）
kbdata.js             检索索引（BM25）
kbtext.js             知识库正文
quotes.js             500 条金句
faqdata.js            常见疑问
kb_checklist.js       规划清单 36 条
plan_detail.js        分段操作细则
version.json          当前版本（客户端据此提示更新）
manifest.json         PWA 清单
```

## 隐私

不收集任何数据。API Key 存在浏览器 localStorage，只用于直连你自己填的接口地址。

## 许可

MIT
