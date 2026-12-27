# Taipei Rider 台北騎士

開放世界機車遊戲：**在真實比例的整個台北市裡，只能騎機車，自由穿梭。**
沒有下車、沒有步行——機車就是你的角色。

地圖使用 OpenStreetMap 真實資料（道路、建築、河流、公園、行政邊界），
離線烘焙成 1 km × 1 km 磚塊，遊戲時依玩家位置串流載入。
從信義區台北 101 旁出發，可以一路騎到淡水河邊、士林、內湖、文山——整個台北市都是你的遊樂場。

完整設計（核心循環、任務、通緝系統、里程碑）見 [docs/GAME_DESIGN.md](docs/GAME_DESIGN.md)。

## 快速開始

需要 Node.js 18 以上。地圖磚塊已包含在 repo 的 `public/data/`，不用另外下載。

```bash
npm install
npm run dev
```

打開終端機顯示的網址（預設 http://localhost:5173）即可遊玩。

其他指令：

```bash
npm run build    # TypeScript 型別檢查 + 打包到 dist/
npm run preview  # 預覽打包結果
```

## 操作

| 輸入 | 動作 |
| --- | --- |
| W / ↑ | 油門 |
| S / ↓ | 煞車（停下後倒車） |
| A D / ← → | 轉向（自動壓車） |
| Space | 手煞車（甩尾過彎） |
| Shift | 加速 |
| R | 回到出生點（信義區，台北 101 旁） |
| 觸控按鈕 | 手機/平板自動顯示 |

## 目前已實作

- **全台北市地圖（真實比例）**：OpenStreetMap 道路網（高速公路到巷弄）、建築量體（真實輪廓與高度估計）、淡水河/基隆河/新店溪/景美溪、公園綠地、松山機場跑道、台北 101 等地標；1 km 磚塊串流載入，約 1.7 km 半徑內即時建構
- 玩家機車：原創低多邊形車款 + 騎士，壓車、車輪轉動、轉向連動前叉
- 騎乘物理：速度感應轉向、手煞車甩尾、建築碰撞（空間雜湊查詢）
- 車流 AI：在真實道路上行駛的汽車、黃色計程車、機車群（含外送箱）；靠右行駛、遵守單行道、路口選路、煞車禮讓玩家
- 追逐鏡頭：平滑跟隨、速度感 FOV 拉伸；午後陽光 + 柔和陰影 + 霧氣
- HUD：速度表（km/h）、即時小地圖（真實路網/河流/綠地/地標）、目前路名、操作提示、觸控按鈕、載入進度

## 地圖資料管線

地圖資料來自 OpenStreetMap，經離線處理後以緊湊格式存放在 `public/data/`
（`manifest.json` + `tiles/<tx>_<tz>.json`），遊戲執行時只讀這些檔案，不連外網。

重新產生資料（例如更新到最新 OSM）：

```bash
node scripts/fetch-osm.mjs    # 從 Overpass API 分區下載到 repo 外的快取目錄（可中斷續傳）
node scripts/build-tiles.mjs  # 簡化、投影、切磚，輸出到 public/data/
```

- 座標：以 (25.037, 121.565) 為原點的等距圓柱投影，單位公尺，+x 向東、+z 向南
- 編碼：半公尺量化 + 差分 + 自訂 varint 字串，整座城市壓在約 12 MB 內
- 建築高度優先用 OSM 的 `height` / `building:levels`，缺值時依類型與面積估計
- 原始 OSM 快取不進 repo（預設放在 `~/workspace/projects/taipei-rider-data-cache/`）

## 專案結構

```
src/
├── main.ts            # 進入點：renderer、燈光、追逐鏡頭、主迴圈、載入畫面
├── config.ts          # 投影、出生點、城市邊界、串流半徑
├── world/
│   ├── tiles.ts       # 磚塊串流、幾何建構（道路/建築/水/綠地）、碰撞、查詢
│   └── codec.ts       # 緊湊座標解碼（與 scripts/lib/codec.mjs 同步）
├── player/rider.ts    # 玩家機車模型、物理、輸入
├── traffic/traffic.ts # 真實路網車流 AI 與車輛模型
└── ui/hud.ts          # 速度表、小地圖、路名
scripts/
├── fetch-osm.mjs      # Overpass 分區下載（快取於 repo 外）
├── build-tiles.mjs    # OSM → 遊戲磚塊
└── make-synthetic.mjs # 離線開發用合成資料（勿提交其輸出）
public/data/           # 烘焙好的全台北地圖磚塊
docs/GAME_DESIGN.md    # 遊戲設計文件
index.html             # HUD 版面與樣式
```

技術棧：Three.js + TypeScript + Vite。

## 路線圖摘要

| 階段 | 內容 |
| --- | --- |
| M0 原型 | 騎車逛城市、車流、HUD |
| M0.5 全地圖（目前） | 真實台北市地圖、串流載入、路網車流 |
| M1 垂直切片 | 外送任務、金錢與升級、日夜循環雛形 |
| M2 Alpha | 行人、通緝/警察、夜市氛圍、雨天、音效 |
| M3 Beta | 河濱與山路玩法、多車款、競速、主線委託、存檔 |
| M4 1.0 | 成就、最佳化、正式發布 |

詳見 [docs/GAME_DESIGN.md](docs/GAME_DESIGN.md)。

## 已知限制

- 地形為平面：陽明山等山區以綠地呈現，尚無高程；隧道與高架道路攤平在地面
- 建築為量體模型：立面為程序化窗格貼圖，無騎樓、招牌與店面細節；部分高度為估計值
- 不含行人道、機車專用道與 `service` 巷弄；橋樑為平面道路（可跨河騎行）
- 無行人、警察、任務系統（已設計，未實作）；車流無紅綠燈與變換車道
- 固定午後光線，無日夜/天氣變化；無音效
- 碰撞僅針對建築；與車輛無碰撞反應（車流會煞車禮讓）

## 授權與素材

地圖資料 © OpenStreetMap contributors，依 [ODbL](https://www.openstreetmap.org/copyright) 授權使用；
遊戲內 HUD 與本文件均標示出處。所有車輛模型、貼圖與名稱皆為原創或程序化生成，
不使用任何第三方品牌或商標素材。
