/**
 * Clean-room optical appearance, wallpaper studio, 31-stage periodic table catalog,
 * effort level definitions, pixel companion roster, and productivity helpers
 * for the EviX Research IDE. Zero runtime dependencies.
 */

export type PrismPaletteId = 'alabaster' | 'crystal' | 'obsidian' | 'warm';
export type PrismAccentId = 'emerald' | 'cobalt' | 'iris' | 'amber' | 'mono';
export type PrismRadiusTier = 'sharp' | 'standard' | 'soft';
export type PrismEffortLevel = 'auto-crystal' | 'balanced' | 'deep' | 'champion';
export type PrismWallpaperPreset =
  | 'none'
  | 'aurora-grid'
  | 'paper-atelier'
  | 'jade-mist'
  | 'amber-dusk'
  | 'custom';
export type PrismCompanionId = 'prism-fox' | 'ink-cat' | 'stat-duck' | 'star-whale';
export type PrismDockTabId = 'appearance' | 'periodic' | 'wallpaper' | 'companions' | 'workspace';

export type PrismOpticalConfig = {
  palette: PrismPaletteId;
  accent: PrismAccentId;
  radiusTier: PrismRadiusTier;
  horizonAura: boolean;
  rippleMatrix: boolean;
  pointerRim: boolean;
  smokedGlass: boolean;
  auraIntensity: number;
  darkPaperComfort: boolean;
  effortLevel: PrismEffortLevel;
  wallpaperPreset: PrismWallpaperPreset;
  wallpaperOpacity: number;
  wallpaperBlur: number;
  convOverlay: number;
  customWallpaperDataUrl: string | null;
  companionsEnabled: boolean;
  companionsRoster: PrismCompanionId[];
  companionsStacked: boolean;
  outlineRailEnabled: boolean;
  draftGuardEnabled: boolean;
  promptEnhancerEnabled: boolean;
};

export const DEFAULT_PRISM_CONFIG: PrismOpticalConfig = {
  palette: 'alabaster',
  accent: 'emerald',
  radiusTier: 'standard',
  horizonAura: true,
  rippleMatrix: true,
  pointerRim: true,
  smokedGlass: true,
  auraIntensity: 68,
  darkPaperComfort: false,
  effortLevel: 'champion',
  wallpaperPreset: 'none',
  wallpaperOpacity: 34,
  wallpaperBlur: 6,
  convOverlay: 68,
  customWallpaperDataUrl: null,
  companionsEnabled: true,
  companionsRoster: ['prism-fox', 'ink-cat', 'stat-duck'],
  companionsStacked: false,
  outlineRailEnabled: true,
  draftGuardEnabled: true,
  promptEnhancerEnabled: true,
};

export const PRISM_PALETTES: ReadonlyArray<{
  id: PrismPaletteId;
  name: string;
  mode: 'light' | 'dark';
  desc: string;
  sideSwatch: string;
  canvasSwatch: string;
  cardSwatch: string;
}> = [
  {
    id: 'alabaster',
    name: '暖白画册',
    mode: 'light',
    desc: '暖瓷宣纸质感 · 长文精读首选',
    sideSwatch: '#EBE6DC',
    canvasSwatch: '#F6F4EE',
    cardSwatch: '#FFFFFF',
  },
  {
    id: 'crystal',
    name: '白昼冷晶',
    mode: 'light',
    desc: '清透冷灰蓝 · 高对比图表检视',
    sideSwatch: '#E8EEF6',
    canvasSwatch: '#F4F7FB',
    cardSwatch: '#FFFFFF',
  },
  {
    id: 'obsidian',
    name: '深空黑曜',
    mode: 'dark',
    desc: '冷调烟熏黑曜 · 夜间沉浸建模',
    sideSwatch: '#09090B',
    canvasSwatch: '#0E0E11',
    cardSwatch: '#15151A',
  },
  {
    id: 'warm',
    name: '暖炭玄岩',
    mode: 'dark',
    desc: '低蓝光暖玄岩 · 柔和深夜写作',
    sideSwatch: '#10100F',
    canvasSwatch: '#141413',
    cardSwatch: '#1C1B19',
  },
];

export const PRISM_ACCENTS: ReadonlyArray<{
  id: PrismAccentId;
  name: string;
  lightHex: string;
  darkHex: string;
}> = [
  { id: 'emerald', name: '翡翠青', lightHex: '#0D6E68', darkHex: '#2DD4BF' },
  { id: 'cobalt', name: '钴蓝', lightHex: '#1D5FD6', darkHex: '#60A5FA' },
  { id: 'iris', name: '鸢尾紫', lightHex: '#6D4AFF', darkHex: '#A78BFA' },
  { id: 'amber', name: '琥珀金', lightHex: '#B4690E', darkHex: '#F59E0B' },
  { id: 'mono', name: '钛银单色', lightHex: '#334155', darkHex: '#CBD5E1' },
];

export const PRISM_RADIUS_TIERS: ReadonlyArray<{
  id: PrismRadiusTier;
  label: string;
}> = [
  { id: 'sharp', label: '锐利切角' },
  { id: 'standard', label: '标准弧度' },
  { id: 'soft', label: '温润胶囊' },
];

export const PRISM_EFFORT_LEVELS: ReadonlyArray<{
  id: PrismEffortLevel;
  label: string;
  shortLabel: string;
  executionMode: 'fast-rich' | 'deep-llm';
  desc: string;
  stars: number;
  isCrystal: boolean;
}> = [
  {
    id: 'auto-crystal',
    label: '切工水晶 · 极速直出',
    shortLabel: '水晶极速',
    executionMode: 'fast-rich',
    desc: '本地 31 阶实证计量 + 大刊装帧封面/页框 + 原生 SVG 与三线表 · 约 1 秒直出 · 0 积分',
    stars: 0,
    isCrystal: true,
  },
  {
    id: 'balanced',
    label: '星辉均衡 · 稳健精校',
    shortLabel: '均衡',
    executionMode: 'fast-rich',
    desc: '31 阶本地计量 + Python 多模型 5 折 ROC / Oster 敏感性 / 缩尾稳健性出版级出图 · 0 积分',
    stars: 2,
    isCrystal: false,
  },
  {
    id: 'deep',
    label: '深空星云 · 学术深扩',
    shortLabel: '深度',
    executionMode: 'deep-llm',
    desc: '31 阶 + Python 6 阶重型计量（ROC / Oster / 中介 / LPA / BH-FDR）出版级出图 + 5 阶云端深写',
    stars: 4,
    isCrystal: false,
  },
  {
    id: 'champion',
    label: '极耀星穹 · 国赛冲奖',
    shortLabel: '国赛满血',
    executionMode: 'deep-llm',
    desc: '48 阶自适应全链计量（含 HTMT / fsQCA / AIPW+E值 / 四向分解 / Uplift Qini / PSM / 亚组森林）+ 14 幅 Python 出版级矢量图 + 剪影词云 + 红队自愈闭环',
    stars: 6,
    isCrystal: false,
  },
];

export const PRISM_WALLPAPER_PRESETS: ReadonlyArray<{
  id: PrismWallpaperPreset;
  name: string;
  desc: string;
  previewGradient: string;
}> = [
  {
    id: 'none',
    name: '极简素净',
    desc: '原生纯光学底面，最高阅读专注度',
    previewGradient: 'linear-gradient(135deg, #F6F4EE 0%, #E8EEF6 100%)',
  },
  {
    id: 'aurora-grid',
    name: '极光观测台',
    desc: '冷调星海极光叠加微弱经纬测绘网格',
    previewGradient: 'radial-gradient(circle at 20% 80%, #1D5FD6 0%, #0E172A 60%, #4C1D95 100%)',
  },
  {
    id: 'paper-atelier',
    name: '暖纸排印工坊',
    desc: '宣纸暖雾与柔金斜照，适合长篇精读',
    previewGradient: 'radial-gradient(circle at 75% 25%, #F5E6C8 0%, #EAE2D3 52%, #D7CFC0 100%)',
  },
  {
    id: 'jade-mist',
    name: '翡翠青岚',
    desc: '青玉薄雾与低饱和水波光晕',
    previewGradient: 'radial-gradient(circle at 30% 75%, #0D9488 0%, #0F2D2B 58%, #134E4A 100%)',
  },
  {
    id: 'amber-dusk',
    name: '琥珀暮光',
    desc: '低蓝光暮色余晖与柔和炭岩暗纹',
    previewGradient: 'radial-gradient(circle at 70% 80%, #D97706 0%, #1E1712 58%, #3B1E0D 100%)',
  },
];

export const PRISM_COMPANIONS: ReadonlyArray<{
  id: PrismCompanionId;
  name: string;
  role: string;
  tagline: string;
}> = [
  { id: 'prism-fox', name: '小棱狐', role: '光学编排员', tagline: '监测 31 阶实证脉络' },
  { id: 'ink-cat', name: '墨迹猫', role: '排印审校猫', tagline: '连点 5 次唤醒彩虹极光' },
  { id: 'stat-duck', name: '显著鸭', role: '显著性守门员', tagline: '严盯 p 值与 HC3 稳健性' },
  { id: 'star-whale', name: '星澜鲸', role: '深海算力鲸', tagline: '守护长篇成稿与引证溯源' },
];

export type PeriodicFamilyId =
  | 'qc'
  | 'desc'
  | 'psych'
  | 'reg'
  | 'seg'
  | 'nlp'
  | 'exhibit'
  | 'robust'
  | 'causal';

export const PERIODIC_FAMILIES: ReadonlyArray<{
  id: PeriodicFamilyId;
  label: string;
  short: string;
}> = [
  { id: 'qc', label: '质控与抽样族', short: '质控' },
  { id: 'desc', label: '描述与差异族', short: '描述' },
  { id: 'psych', label: '信效度核验族', short: '信效' },
  { id: 'reg', label: '回归与传导族', short: '回归' },
  { id: 'seg', label: '诊断与分群族', short: '分群' },
  { id: 'nlp', label: '文本与语义族', short: '文本' },
  { id: 'exhibit', label: '图谱与决策族', short: '决策' },
  { id: 'robust', label: '高阶稳健与准实验族', short: '稳健' },
  { id: 'causal', label: '非线性组态与预测族', short: '高阶' },
];

export type PeriodicModelElement = {
  atomicNumber: number;
  symbol: string;
  name: string;
  family: PeriodicFamilyId;
  resultIdHint: string;
  methods: string[];
  summary: string;
  promptHint: string;
  pythonOperatorId?: string;
};

export const PERIODIC_EMPIRICAL_MODELS: ReadonlyArray<PeriodicModelElement> = [
  { atomicNumber: 1, symbol: 'Qc', name: '四阶清洗质控', family: 'qc', resultIdHint: 'ide-qc-4stage', methods: ['quality-control'], summary: '缺失、时长、雷同与异常四步筛检', promptHint: '@全流程成稿 请复核四阶数据清洗与有效样本回收台账' },
  { atomicNumber: 2, symbol: 'Rk', name: '事后加权校准', family: 'qc', resultIdHint: 'ide-raking', methods: ['sampling-frame'], summary: 'Raking 迭代权重与设计效应 Deff_w', promptHint: '@全流程成稿 请核验多阶段分层抽样与事后加权 Deff_w' },
  { atomicNumber: 3, symbol: 'Fr', name: '核心频数分布', family: 'desc', resultIdHint: 'ide-freq', methods: ['frequency'], summary: '样本人口学与区域构成频数表', promptHint: '@数据分析 请输出核心样本结构频数分布图与三线表' },
  { atomicNumber: 4, symbol: 'Xt', name: '列联卡方检验', family: 'desc', resultIdHint: 'ide-xtab', methods: ['crosstab'], summary: '交叉列联 χ² 与 Cramér V 关联', promptHint: '@数据分析 请检验关键人口特征交叉列联卡方与效应量' },
  { atomicNumber: 5, symbol: 'Nu', name: '连续分布刻画', family: 'desc', resultIdHint: 'ide-num', methods: ['numeric'], summary: '均值、标准差、中位数、偏度与峰度', promptHint: '@数据分析 请计算核心结果变量的连续分布与正态性检验' },
  { atomicNumber: 6, symbol: 'Dm', name: '综合描述矩阵', family: 'desc', resultIdHint: 'ide-desc-matrix', methods: ['descriptive'], summary: '全量构念均值与离散度总表', promptHint: '@数据分析 请整理多变量综合描述性统计总表' },
  { atomicNumber: 7, symbol: 'Lk', name: '李克特发散图', family: 'desc', resultIdHint: 'ide-likert', methods: ['likert'], summary: '量表正向/中性/负向比例堆叠', promptHint: '@数据分析 请绘制核心服务感知量表李克特发散堆叠图' },
  { atomicNumber: 8, symbol: 'Gr', name: '组间均值差异', family: 'desc', resultIdHint: 'ide-groups-2-', methods: ['groups'], summary: 'ANOVA / Welch F 与 η² 效应量', promptHint: '@数据分析 请检验不同片区或群体的满意度组间差异' },
  { atomicNumber: 9, symbol: 'Gp', name: '群体维度轮廓', family: 'desc', resultIdHint: 'ide-groups-2', methods: ['groups', 'profile'], summary: '跨细分群体各评价维度对比', promptHint: '@数据分析 请绘制不同人群的多维满意度轮廓对比' },
  { atomicNumber: 10, symbol: 'Cr', name: '相关系数矩阵', family: 'desc', resultIdHint: 'ide-corr-matrix', methods: ['correlation'], summary: '全构念 Pearson 相关热力矩阵', promptHint: '@数据分析 请输出全构念相关系数矩阵热力图' },
  { atomicNumber: 11, symbol: 'Sp', name: 'Spearman 秩相关', family: 'desc', resultIdHint: 'ide-spearman', methods: ['spearman'], summary: '非参数单调关联稳健复核', promptHint: '@数据分析 请补充核心自变量与结果变量的 Spearman 秩相关检验' },
  { atomicNumber: 12, symbol: 'α', name: 'Cronbach 信度', family: 'psych', resultIdHint: 'ide-alpha', methods: ['alpha'], summary: '总量表与各维度内部一致性 α', promptHint: '@数据分析 请核验总量表与分维度的 Cronbach α 信度系数' },
  { atomicNumber: 13, symbol: 'Ko', name: 'KMO 与 CMB', family: 'psych', resultIdHint: 'ide-kmo-cmb', methods: ['adequacy'], summary: 'KMO、Bartlett 球形与 Harman 单因子', promptHint: '@数据分析 请检验 KMO 效度、Bartlett 球形检验与共同方法偏差' },
  { atomicNumber: 14, symbol: 'Ef', name: '探索因子 EFA', family: 'psych', resultIdHint: 'ide-efa', methods: ['efa'], summary: '主成分正交旋转载荷与方差解释', promptHint: '@数据分析 请运行探索性因子分析 EFA 与方差解释率汇总' },
  { atomicNumber: 15, symbol: 'Sc', name: '碎石图与特征值', family: 'psych', resultIdHint: 'ide-validity-scree', methods: ['validity'], summary: '因子特征值碎石折线结构效度', promptHint: '@数据分析 请绘制因子提取碎石图并验证结构效度' },
  { atomicNumber: 16, symbol: 'Ol', name: 'OLS 多元回归', family: 'reg', resultIdHint: 'ide-ols', methods: ['regression'], summary: '多元线性回归系数、VIF 与 R²', promptHint: '@数据分析 请构建整体满意度 OLS 多元线性回归模型' },
  { atomicNumber: 17, symbol: 'Hc', name: 'HC3 稳健标准误', family: 'reg', resultIdHint: 'ide-ols-hc3', methods: ['ols-hc3'], summary: 'MacKinnon–White 异方差稳健敏感性', promptHint: '@数据分析 请执行 HC3 异方差稳健标准误敏感性复核' },
  { atomicNumber: 18, symbol: 'Lg', name: 'Logistic 转化', family: 'reg', resultIdHint: 'ide-logit', methods: ['logistic'], summary: '二元 Logit 回归 OR 值与 95% CI', promptHint: '@数据分析 请拟合复购或推荐意愿二元 Logistic 回归模型' },
  { atomicNumber: 19, symbol: 'Me', name: 'Bootstrap 中介', family: 'reg', resultIdHint: 'ide-mediation', methods: ['mediation'], summary: '间接关联路径与 95% 置信区间', promptHint: '@数据分析 请检验核心感知维度的 Bootstrap 间接传导路径' },
  { atomicNumber: 20, symbol: 'Ht', name: '分群异质性回归', family: 'reg', resultIdHint: 'ide-heterogeneity', methods: ['descriptive'], summary: '不同特征子样本边际关联差异', promptHint: '@数据分析 请补充关键人群分组回归异质性检验表' },
  { atomicNumber: 21, symbol: 'Ip', name: '隐性 IPA 象限', family: 'seg', resultIdHint: 'ide-ipa', methods: ['ipa'], summary: '回归重要度 × 实测表现四象限诊断', promptHint: '@数据分析 请绘制回归派生隐性 IPA 绩效改进四象限图' },
  { atomicNumber: 22, symbol: 'Km', name: 'K-means 聚类', family: 'seg', resultIdHint: 'ide-kmeans', methods: ['kmeans', 'cluster'], summary: '轮廓系数择优分群与簇心刻画', promptHint: '@数据分析 请执行 K-means 消费者分群并输出轮廓系数与画像' },
  { atomicNumber: 23, symbol: 'Rd', name: '分群雷达轮廓', family: 'seg', resultIdHint: 'ide-cluster-radar', methods: ['cluster-radar'], summary: '各细分群体多维特征雷达图', promptHint: '@数据分析 请绘制细分客群多维特征雷达轮廓图' },
  { atomicNumber: 24, symbol: 'Ex', name: '分群外生变量检验', family: 'seg', resultIdHint: 'ide-cluster-exog', methods: ['groups'], summary: '各聚类簇在行为结果上的外生差异', promptHint: '@数据分析 请检验不同聚类人群的外生消费行为差异' },
  { atomicNumber: 25, symbol: 'Pa', name: '帕累托 80/20', family: 'seg', resultIdHint: 'ide-multi-pareto', methods: ['pareto'], summary: '多选题痛点二八集中度累计曲线', promptHint: '@数据分析 请对多选痛点开展帕累托 80/20 集中度分析' },
  { atomicNumber: 26, symbol: 'Wc', name: '开放文本词云', family: 'nlp', resultIdHint: 'ide-open-wordcloud', methods: ['wordcloud'], summary: '真实开放建议高频痛点矢量词云', promptHint: '@数据分析 请对开放建议列生成高频痛点原生矢量词云' },
  { atomicNumber: 27, symbol: 'Co', name: '语义共现网络', family: 'nlp', resultIdHint: 'ide-open-cooccurrence', methods: ['cooccurrence'], summary: '开放文本关键词共现聚类图谱', promptHint: '@数据分析 请构建开放建议高频词语义共现聚类网络' },
  { atomicNumber: 28, symbol: 'Tf', name: '分群语义对比', family: 'nlp', resultIdHint: 'ide-cluster-tfidf', methods: ['cluster-tfidf'], summary: '各聚类簇开放诉求相对提及率 Lift', promptHint: '@数据分析 请对比不同聚类人群的开放文本差异化痛点词' },
  { atomicNumber: 29, symbol: 'Rm', name: '研究技术路线图', family: 'exhibit', resultIdHint: 'ide-roadmap-diagram', methods: ['framework'], summary: '五阶段实证逻辑闭环矢量路线图', promptHint: '@全流程成稿 请生成本研究五阶段技术路线矢量框图' },
  { atomicNumber: 30, symbol: 'Qt', name: '问卷构念结构树', family: 'exhibit', resultIdHint: 'ide-questionnaire-tree', methods: ['diagram'], summary: '问卷题组与潜变量测量映射树', promptHint: '@问卷设计 请生成问卷模块与潜变量题项映射结构树' },
  { atomicNumber: 31, symbol: 'Ac', name: '四要素施策矩阵', family: 'exhibit', resultIdHint: 'ide-action-matrix', methods: ['policy-matrix'], summary: '主体 × 举措 × 周期 × KPI 闭环表', promptHint: '@国赛精修润色 请输出四要素分级施策与可量化 KPI 矩阵表' },
  { atomicNumber: 32, symbol: 'Mk', name: '多模型 5 折 ROC', family: 'causal', resultIdHint: 'py-model-pk', methods: ['model-pk'], summary: 'Logit/RF/GBDT 五折样本外 AUC 擂台', promptHint: '@数据分析 请运行多模型 5 折交叉验证 ROC 对比与特征贡献排序', pythonOperatorId: 'model-pk' },
  { atomicNumber: 33, symbol: 'Os', name: 'Oster 混淆边界', family: 'robust', resultIdHint: 'py-oster-bounds', methods: ['oster-bounds'], summary: '未观测遗漏变量临界比例 |δ*| 曲线', promptHint: '@数据分析 请计算 Oster 未观测混淆敏感性临界值 δ*', pythonOperatorId: 'oster-bounds' },
  { atomicNumber: 34, symbol: 'Wn', name: '缩尾稳健矩阵', family: 'robust', resultIdHint: 'py-winsorize-multiverse', methods: ['winsorize-robustness'], summary: '极端值缩尾与多子样本规格森林图', promptHint: '@数据分析 请执行缩尾与子样本多规格稳健性矩阵检验', pythonOperatorId: 'winsorize-robustness' },
  { atomicNumber: 35, symbol: 'Bm', name: '重型中介传导', family: 'robust', resultIdHint: 'py-bootstrap-mediation', methods: ['mediation-bootstrap'], summary: 'Python 1000 次 Bootstrap 中介路径', promptHint: '@数据分析 请执行 1000 次重采样 Bootstrap 中介传导检验', pythonOperatorId: 'bootstrap-mediation' },
  { atomicNumber: 36, symbol: 'Lp', name: '潜在剖面 LPA', family: 'causal', resultIdHint: 'py-lpa-profile', methods: ['latent-profile'], summary: 'BIC 拐点与 Entropy 概率潜在类别', promptHint: '@数据分析 请运行潜在剖面分析 LPA 并检验 BIC 拐点与 Entropy', pythonOperatorId: 'latent-profile' },
  { atomicNumber: 37, symbol: 'Fd', name: 'BH-FDR 火山图', family: 'robust', resultIdHint: 'py-fdr-volcano', methods: ['fdr-multiplicity'], summary: 'Benjamini-Hochberg 与 Holm 假阳性控制', promptHint: '@数据分析 请执行 BH-FDR 与 Holm 多重假设检验校正', pythonOperatorId: 'fdr-multiplicity' },
  { atomicNumber: 38, symbol: 'Sg', name: '亚组异质森林', family: 'robust', resultIdHint: 'py-subgroup-forest', methods: ['subgroup-forest'], summary: '分层条件斜率与 Cochran Q / I²', promptHint: '@数据分析 请绘制按人群分层的多亚组异质性森林图', pythonOperatorId: 'subgroup-forest' },
  { atomicNumber: 39, symbol: 'Ps', name: 'PSM 平衡匹配', family: 'robust', resultIdHint: 'py-psm-balance', methods: ['psm-balance'], summary: '1:1 卡尺倾向得分匹配与 Love Plot', promptHint: '@数据分析 请执行倾向得分匹配 PSM 与协变量平衡 Love Plot', pythonOperatorId: 'psm-balance' },
  { atomicNumber: 40, symbol: 'Md', name: '调节简单斜率', family: 'robust', resultIdHint: 'py-moderation-slopes', methods: ['moderation-slopes'], summary: '均值中心化交互项与 ±1SD 边际斜率', promptHint: '@数据分析 请运行均值中心化调节效应与简单斜率检验', pythonOperatorId: 'moderation-slopes' },
  { atomicNumber: 41, symbol: 'Fl', name: 'HTMT 效度矩阵', family: 'psych', resultIdHint: 'py-fornell-larcker', methods: ['fornell-larcker'], summary: 'CR/AVE 与 Fornell-Larcker / HTMT 热图', promptHint: '@数据分析 请核验潜变量 CR、AVE 与 Fornell-Larcker/HTMT 区分效度', pythonOperatorId: 'fornell-larcker' },
  { atomicNumber: 42, symbol: 'Qa', name: 'fsQCA 并发组态', family: 'causal', resultIdHint: 'py-fsqca-config', methods: ['fsqca'], summary: '模糊集定性比较与 Fiss 符号矩阵', promptHint: '@数据分析 请执行 fsQCA 模糊集定性比较组态路径分析', pythonOperatorId: 'fsqca' },
  { atomicNumber: 43, symbol: 'Ai', name: 'AIPW 与 E 值', family: 'causal', resultIdHint: 'py-aipw-evalue', methods: ['aipw-evalue'], summary: '双重稳健净差异与 VanderWeele E-value', promptHint: '@数据分析 请运行双重稳健 AIPW 估计并测算 VanderWeele E-value', pythonOperatorId: 'aipw-evalue' },
  { atomicNumber: 44, symbol: 'Fw', name: '四向中介交互', family: 'causal', resultIdHint: 'py-fourway-decomp', methods: ['fourway-decomp'], summary: 'VanderWeele 四向 CDE/INT/PIE 瀑布分解', promptHint: '@数据分析 请执行 VanderWeele 四向中介-交互分解瀑布分析', pythonOperatorId: 'fourway-decomp' },
  { atomicNumber: 45, symbol: 'Up', name: 'Uplift Qini 树', family: 'causal', resultIdHint: 'py-uplift-qini', methods: ['uplift-qini'], summary: '诚实样本分割异质增益靶向策略树', promptHint: '@数据分析 请构建诚实分割 Uplift 策略树与 Qini 靶向曲线', pythonOperatorId: 'uplift-qini' },
  { atomicNumber: 46, symbol: 'Kn', name: 'KANO 需求象限', family: 'causal', resultIdHint: 'py-kano-demand', methods: ['kano'], summary: '正反成对题项 Better-Worse 四象限', promptHint: '@数据分析 请执行 KANO 需求归类与 Better-Worse 四象限图', pythonOperatorId: 'kano' },
  { atomicNumber: 47, symbol: 'Sw', name: '主题剪影词云', family: 'nlp', resultIdHint: 'ide-open-wordcloud', methods: ['wordcloud'], summary: 'Python 1400×680 意象剪影 + Top12 双轴图', promptHint: '@数据分析 请渲染开放文本主题意象剪影双轴词云' },
  { atomicNumber: 48, symbol: 'Jc', name: '红队盲审闭环', family: 'exhibit', resultIdHint: 'ide-action-matrix', methods: ['policy-matrix', 'quality-control'], summary: '650KB 五维国赛评审法庭与自动自愈', promptHint: '@国赛精修润色 请执行全书红队盲审自检与一键自愈' },
];

const STORAGE_KEY = 'evix.prism.optical.v1';
const DRAFT_STORAGE_KEY = 'evix.prism.composer.draft.v1';

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.round(val)));
}

export function paletteModeOf(id: PrismPaletteId): 'light' | 'dark' {
  return id === 'obsidian' || id === 'warm' ? 'dark' : 'light';
}

export function parsePrismConfigObject(
  parsed: Partial<PrismOpticalConfig>,
  fallbackTheme: 'light' | 'dark',
): PrismOpticalConfig {
  const palette: PrismPaletteId =
    parsed.palette && ['alabaster', 'crystal', 'obsidian', 'warm'].includes(parsed.palette)
      ? parsed.palette
      : fallbackTheme === 'dark'
        ? 'obsidian'
        : 'alabaster';
  const accent: PrismAccentId =
    parsed.accent && ['emerald', 'cobalt', 'iris', 'amber', 'mono'].includes(parsed.accent)
      ? parsed.accent
      : 'emerald';
  const radiusTier: PrismRadiusTier =
    parsed.radiusTier && ['sharp', 'standard', 'soft'].includes(parsed.radiusTier)
      ? parsed.radiusTier
      : 'standard';
  const effortLevel: PrismEffortLevel =
    parsed.effortLevel &&
    ['auto-crystal', 'balanced', 'deep', 'champion'].includes(parsed.effortLevel)
      ? parsed.effortLevel
      : 'auto-crystal';
  const wallpaperPreset: PrismWallpaperPreset =
    parsed.wallpaperPreset &&
    ['none', 'aurora-grid', 'paper-atelier', 'jade-mist', 'amber-dusk', 'custom'].includes(
      parsed.wallpaperPreset,
    )
      ? parsed.wallpaperPreset
      : 'none';
  const validCompanionIds = new Set<PrismCompanionId>([
    'prism-fox',
    'ink-cat',
    'stat-duck',
    'star-whale',
  ]);
  const roster = Array.isArray(parsed.companionsRoster)
    ? parsed.companionsRoster.filter((id): id is PrismCompanionId => validCompanionIds.has(id))
    : DEFAULT_PRISM_CONFIG.companionsRoster;
  const customWallpaperDataUrl =
    typeof parsed.customWallpaperDataUrl === 'string' &&
    /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i.test(parsed.customWallpaperDataUrl) &&
    parsed.customWallpaperDataUrl.length <= 2_600_000
      ? parsed.customWallpaperDataUrl
      : null;

  return {
    palette,
    accent,
    radiusTier,
    horizonAura: typeof parsed.horizonAura === 'boolean' ? parsed.horizonAura : true,
    rippleMatrix: typeof parsed.rippleMatrix === 'boolean' ? parsed.rippleMatrix : true,
    pointerRim: typeof parsed.pointerRim === 'boolean' ? parsed.pointerRim : true,
    smokedGlass: typeof parsed.smokedGlass === 'boolean' ? parsed.smokedGlass : true,
    auraIntensity: clampNumber(parsed.auraIntensity, 0, 100, 68),
    darkPaperComfort: typeof parsed.darkPaperComfort === 'boolean' ? parsed.darkPaperComfort : false,
    effortLevel,
    wallpaperPreset:
      wallpaperPreset === 'custom' && !customWallpaperDataUrl ? 'none' : wallpaperPreset,
    wallpaperOpacity: clampNumber(parsed.wallpaperOpacity, 8, 85, 34),
    wallpaperBlur: clampNumber(parsed.wallpaperBlur, 0, 24, 6),
    convOverlay: clampNumber(parsed.convOverlay, 0, 92, 68),
    customWallpaperDataUrl,
    companionsEnabled:
      typeof parsed.companionsEnabled === 'boolean' ? parsed.companionsEnabled : true,
    companionsRoster: roster.length > 0 ? roster : DEFAULT_PRISM_CONFIG.companionsRoster,
    companionsStacked:
      typeof parsed.companionsStacked === 'boolean' ? parsed.companionsStacked : false,
    outlineRailEnabled:
      typeof parsed.outlineRailEnabled === 'boolean' ? parsed.outlineRailEnabled : true,
    draftGuardEnabled:
      typeof parsed.draftGuardEnabled === 'boolean' ? parsed.draftGuardEnabled : true,
    promptEnhancerEnabled:
      typeof parsed.promptEnhancerEnabled === 'boolean' ? parsed.promptEnhancerEnabled : true,
  };
}

export function loadPrismOpticalConfig(fallbackTheme: 'light' | 'dark'): PrismOpticalConfig {
  if (typeof window === 'undefined') {
    return {
      ...DEFAULT_PRISM_CONFIG,
      palette: fallbackTheme === 'dark' ? 'obsidian' : 'alabaster',
    };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        ...DEFAULT_PRISM_CONFIG,
        palette: fallbackTheme === 'dark' ? 'obsidian' : 'alabaster',
      };
    }
    const parsed = JSON.parse(raw) as Partial<PrismOpticalConfig>;
    return parsePrismConfigObject(parsed, fallbackTheme);
  } catch {
    return {
      ...DEFAULT_PRISM_CONFIG,
      palette: fallbackTheme === 'dark' ? 'obsidian' : 'alabaster',
    };
  }
}

export function savePrismOpticalConfig(config: PrismOpticalConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    /* If custom wallpaper exceeds localStorage quota, persist without the image blob */
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          ...config,
          wallpaperPreset: config.wallpaperPreset === 'custom' ? 'none' : config.wallpaperPreset,
          customWallpaperDataUrl: null,
        }),
      );
    } catch {
      /* Ignore restricted storage */
    }
  }
}

export function exportSanitizedPrismConfig(config: PrismOpticalConfig): string {
  const safe = {
    schema: 'evix.prism.optical.v1',
    exportedAt: new Date().toISOString(),
    config: {
      ...config,
      customWallpaperDataUrl: null,
      wallpaperPreset: config.wallpaperPreset === 'custom' ? 'none' : config.wallpaperPreset,
    },
  };
  return JSON.stringify(safe, null, 2);
}

export function importPrismConfigJson(
  rawJson: string,
  fallbackTheme: 'light' | 'dark',
): PrismOpticalConfig | null {
  try {
    const parsed = JSON.parse(rawJson) as { config?: Partial<PrismOpticalConfig> } & Partial<PrismOpticalConfig>;
    const payload = parsed && typeof parsed === 'object' && parsed.config ? parsed.config : parsed;
    if (!payload || typeof payload !== 'object') return null;
    return parsePrismConfigObject(payload, fallbackTheme);
  } catch {
    return null;
  }
}

export function loadSavedComposerDraft(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(DRAFT_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveComposerDraft(text: string): void {
  if (typeof window === 'undefined') return;
  try {
    if (!text.trim()) {
      window.localStorage.removeItem(DRAFT_STORAGE_KEY);
    } else {
      window.localStorage.setItem(DRAFT_STORAGE_KEY, text.slice(0, 6000));
    }
  } catch {
    /* Ignore storage quota */
  }
}

export function clearPrismLocalCaches(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(DRAFT_STORAGE_KEY);
  } catch {
    /* Ignore */
  }
}

/**
 * Deterministic academic prompt enhancer (zero external calls):
 * Elevates brief colloquial requests into competition-grade empirical study instructions.
 */
export function enhanceResearchPromptLocally(rawPrompt: string, hasDataset: boolean): string {
  const cleaned = rawPrompt.trim();
  if (!cleaned) return '';
  const hasCommandPrefix = /^@[^\s]+/u.test(cleaned);
  const body = cleaned.replace(/^@[^\s]+\s*/u, '').trim();

  if (/(?:问卷|题项|量表|预调查)/u.test(cleaned) && !/(?:全流程|成稿|建模)/u.test(cleaned)) {
    const prefix = hasCommandPrefix ? cleaned.match(/^@[^\s]+/u)?.[0] ?? '@问卷设计' : '@问卷设计';
    return `${prefix} 请围绕“${body || '当前课题'}”构建完整问卷蓝图：包含匿名伦理导语、硬性资格甄别与跳题逻辑、多维 5 级李克特量表（含反向校验与注意力陷阱题）及开放建议题，并附题项—统计模型映射表。`;
  }

  if (/(?:润色|审查|边界|体检|去模板|因果)/u.test(cleaned) && !/(?:全流程|成稿)/u.test(cleaned)) {
    const prefix = hasCommandPrefix ? cleaned.match(/^@[^\s]+/u)?.[0] ?? '@国赛精修润色' : '@国赛精修润色';
    return `${prefix} 请对当前报告执行全稿规范审校：严格将横截面数据的因果断言修正为统计关联表述，核对全部 p 值与 95% CI 规范格式，消除模板化套话，并核验 65 页双卷篇幅与盲审匿名合规。`;
  }

  const prefix = hasCommandPrefix ? cleaned.match(/^@[^\s]+/u)?.[0] ?? '@全流程成稿' : '@全流程成稿';
  const dataClause = hasDataset
    ? '基于已载入的实测问卷底表依次执行四阶清洗质控、Raking 事后加权与 Deff_w 核验、信效度与 Harman 检验、OLS 回归与 HC3 稳健标准误敏感性复核、Logistic 转化、Bootstrap 中介关联、隐性 IPA、K-means 分群及开放文本词云/共现与帕累托 80/20 分析'
    : '围绕课题自动匹配双段标题与高分论证母型，构建完整研究框架、问卷结构树、技术路线图与全套实证分析章节';

  return `${prefix} ${body || '请完成本研究全流程实证分析与成稿'}。要求：${dataClause}；严格坚守横截面关联表述边界，配套原生矢量图与规范三线表，摘要控制在 900–1000 字单页规范，并输出含主体—举措—周期—KPI 的四要素分级对策矩阵。`;
}

export type BtwAnswer = {
  question: string;
  title: string;
  answer: string;
  tag: string;
};

/**
 * Ephemeral /btw side-question knowledge oracle:
 * Answers competition rules & statistical methodology questions in a floating popover
 * without polluting the active research thread or staged diffs.
 */
export function answerBtwSideQuestion(
  rawQuery: string,
  context: { modelsCount: number; estimatedPages: number; juryScore: number; sampleRows: number },
): BtwAnswer {
  const q = rawQuery.replace(/^\/btw\s*/iu, '').trim();
  const low = q.toLowerCase();

  if (/hc3|异方差|稳健标准误|robust/iu.test(low)) {
    return {
      question: q,
      title: 'MacKinnon–White HC3 稳健标准误',
      tag: '回归稳健性',
      answer:
        '横截面问卷数据常存在条件异方差，普通 OLS 标准误可能低估或高估 t 统计量。HC3 通过样本杠杆率 (1−h_ii)² 对残差平方加权构造三明治协方差矩阵，在小中样本下表现最保守稳健；若主变量在 OLS 与 HC3 下显著性一致，结论抗异方差能力即获证实。',
    };
  }
  if (/deff|加权|raking|抽样误差/iu.test(low)) {
    return {
      question: q,
      title: '事后加权 Raking 与设计效应 Deff_w',
      tag: '抽样与加权',
      answer:
        '当回收样本在性别、片区等维度偏离总体框时，可用迭代比例拟合 (Raking) 校准边际分布。权重方差会放大抽样误差，Kish 设计效应 Deff_w = 1 + CV²(w)，有效样本量 n_eff = n / Deff_w，95% 最大允许误差按 e = 1.96√(0.25·Deff_w / n) 报告最严谨。',
    };
  }
  if (/65|页数|红线|双卷|盲审|格式/iu.test(low)) {
    return {
      question: q,
      title: '第十七届国赛 65 页红线与双卷盲审规范',
      tag: '竞赛规范',
      answer: `正文（含封面、目录、摘要、正文与参考文献）总页数须严格 ≤ 65 页，附录问卷与详表独立归入附录卷；全文不得出现学校、院系、指导教师或队员姓名。当前项目估算 ${context.estimatedPages}/65 页，体检评分 ${context.juryScore}/100。`,
    };
  }
  if (/因果|横截面|相关性|归因/iu.test(low)) {
    return {
      question: q,
      title: '横截面数据因果克制语法',
      tag: '红队审校',
      answer:
        '一次性横截面问卷无法识别严格因果效应。正文中应避免“显著导致、必然引发、决定了”等强因果措辞，统一使用“呈显著正向统计关联、边际相关系数为 β、在控制其他特征后与……正相关”及“间接关联路径”，可零扣分通过评审红线。',
    };
  }
  if (/kmo|cmb|harman|信度|alpha|α|efa/iu.test(low)) {
    return {
      question: q,
      title: '信效度与共同方法偏差 (CMB) 门槛',
      tag: '测量核验',
      answer:
        '一般要求 Cronbach α ≥ 0.70（探索量表 ≥ 0.65）、KMO ≥ 0.70 且 Bartlett 球形检验 p < 0.001；Harman 单因子未旋转第一主成分方差解释率低于 40%（严格标准 < 50%），表明不存在严重单一来源共同方法偏差。',
    };
  }
  if (/ipa|帕累托|pareto|kano|kmeans|聚类/iu.test(low)) {
    return {
      question: q,
      title: '诊断与分群阶梯衔接逻辑',
      tag: '策略诊断',
      answer:
        '推荐“隐性 IPA 找优先改进维 → 帕累托 80/20 锁核心痛点 → K-means 轮廓系数分群识别目标客群 → 分群开放文本 Lift 提取各群原声”，最终直接落到“主体—举措—周期—KPI”四要素矩阵，形成评审最青睐的闭环证据链。',
    };
  }
  return {
    question: q || '当前项目速览',
    title: '侧边瞬问 · 当前项目实时快照',
    tag: '瞬问不扰主线',
    answer: `当前工作区已载入样本 ${context.sampleRows} 份、已锁定 ${context.modelsCount} 阶实证模型、估算篇幅 ${context.estimatedPages}/65 页、导师体检基准 ${context.juryScore}/100。你可继续用 /btw 追问 HC3、Deff_w、KMO/CMB、65 页红线或因果边界规范，均不会打断主研究对话。`,
  };
}
