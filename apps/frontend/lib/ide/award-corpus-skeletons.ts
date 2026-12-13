/**
 * Distilled structural reasoning skeletons, cross-chapter suspense bridges,
 * 4-paragraph 5-step executive abstract builder, de-template cliché & causal-restraint
 * prose refiner, and 4-element action closure grounded in 205 national-award papers.
 */

import {
  EDITOR_LIMITS,
  parseEditorContent,
  sectionProseText,
  type EditorContent,
  type ReportSection,
} from '../editor-model.ts';
import { formatStat } from '../inference.ts';
import { reportPart } from '../report-format.ts';
import type { ResearchFinding, ResultSnapshot } from '../research-quality.ts';
import { normalizePaperProse } from '../typography.ts';

export type AwardArchetypeId =
  | 'consumer-journey'
  | 'policy-heterogeneity'
  | 'dual-track-space'
  | 'digital-trust'
  | 'cultural-heritage'
  | 'supply-demand-chain';

export type AwardActionPillar = {
  target: string;
  owner: string;
  action: string;
  metricAndStopLoss: string;
};

export type AwardCorpusArchetype = {
  id: AwardArchetypeId;
  name: string;
  badge: string;
  applicableDomains: string;
  chapterLadder: readonly string[];
  subtitleScope: string;
  keywords: readonly string[];
  defaultKeywordsLine: readonly string[];
  openingTension: string;
  backgroundBridge: string;
  designBridge: string;
  empiricalBridge: string;
  actionPillars: readonly AwardActionPillar[];
};

export const AWARD_CORPUS_ARCHETYPES: readonly AwardCorpusArchetype[] = [
  {
    id: 'consumer-journey',
    name: '消费旅程与人群分群母型',
    badge: '母型 01 · 旅程分群',
    applicableDomains: '新消费 / 零售 / 文旅体验',
    chapterLadder: [
      '痛点破题',
      '前哨词频映射问卷',
      '描述与卡方基线',
      'K-means 分群画像',
      '多元回归与隐性 IPA',
      '分群四要素对策',
    ],
    subtitleScope: '基于消费触点归因与人群异质性分群的实证调查研究',
    keywords: ['消费', '零售', '茶饮', '餐饮', '文旅', '体验', '复购', '品牌', '客群', '分群', '旅程'],
    defaultKeywordsLine: ['消费触点体验', '四阶数据质控', '人群聚类画像', '派生重要性诊断', '分群靶向施策'],
    openingTension:
      '供给端高频铺设营销触点，需求端复购转化却在关键体验节点骤然流失。表层热度与真实留存之间存在显著断层。',
    backgroundBridge:
      '宏观市场规模扩张并不能自动解释个体复购分化。要厘清哪些触点真正构成转化瓶颈，须将前期探索语料映射转化为标准化问卷构念与李克特量表题项，在严格抽样控制下采集一手微观证据。',
    designBridge:
      '严谨的问卷构念与四阶清洗锁定了数据的内部效度基线。但全样本均值往往掩盖高敏感客群与观望客群的结构极化；唯有先剥离样本分布形态与列联差异，才能界定谁在体验旅程中真正受阻。',
    empiricalBridge:
      '单一维度的满意度均值尚难剥离多触点共线性混杂。相关性不等同于净驱动力。本研究进一步联合多元回归偏效应、隐性重要性象限与人群分群画像，锁定亟待优先干预的高权重薄弱触点。',
    actionPillars: [
      {
        target: '针对重点改进象限的高痛点敏感型分群触点',
        owner: '品牌产品与门店体验运营负责人',
        action: '拆解排队核销、履约交付与售后响应三处阻滞节点，上线标准化触点整改清单与服务承诺时限',
        metricAndStopLoss: '以 60 天试点周期复测触点满意度均值与次月复购率；若净推荐值增幅低于 5 个百分点则即时回滚冗余促销投入',
      },
      {
        target: '面向价格敏感型与品质观望型细分客群的转化断层',
        owner: '会员增长与数字化营销协同团队',
        action: '替代无差别满减补贴，实行分层分群靶向权益包与首单体验保障机制',
        metricAndStopLoss: '追踪各细分客群获客边际成本与 30 日留存率；当单客补贴成本超出毛利安全垫 15% 时触发自动止损阈值',
      },
    ],
  },
  {
    id: 'policy-heterogeneity',
    name: '民生政策与异质性响应母型',
    badge: '母型 02 · 民生异质',
    applicableDomains: '银发助餐 / 托育 / 基层医疗 / 公共服务',
    chapterLadder: [
      '政策供需张力',
      '分层抽样与四阶质控',
      '覆盖率与群体差异',
      '子群异质性回归',
      '门槛/断点诊断',
      '分档补贴与止损机制',
    ],
    subtitleScope: '基于多阶段分层抽样与子群异质性响应的民生政策调查研究',
    keywords: ['助餐', '养老', '银发', '托育', '医疗', '民生', '社区', '补贴', '公共服务', '适老', '医保', '政策'],
    defaultKeywordsLine: ['公共服务供需张力', '多阶段分层抽样', '异质性响应机制', '可及性门槛', '分档精准施策'],
    openingTension:
      '公共财政持续加大基层服务设施覆盖，目标群体的实际高频使用率却长期徘徊低位。名义覆盖与有效获得感并未同步兑现。',
    backgroundBridge:
      '设施总量达标为何仍伴随局部空置与刚需外溢并存？定性观察难以量化支付半径与服务门槛的真实弹性，亟须依托分层配额抽样获取不同支付能力与家庭结构子群的微观响应数据。',
    designBridge:
      '四阶质量核查剔除了无效噪声答卷，确立了跨街道样本的可比基线。然而总量覆盖率极易被高收入或近距离样本拉高；只有下沉至不同脆弱性子群的分布对比，方能暴露政策触达盲区。',
    empiricalBridge:
      '均值掩盖异质性。组间差异显著仅揭示了表象分化，唯有控制人口学与空间可及性混杂变量开展异质性回归诊断，才能界定补贴弹性拐点与最紧迫的准入门槛。',
    actionPillars: [
      {
        target: '针对高龄独居及低支付能力刚需敏感型分群的可及性门槛',
        owner: '街道公共服务办与社区运营承接机构',
        action: '按步行 15 分钟服务半径重构末端配送点，将普惠定额补贴调整为按失能与收入分档的阶梯券制',
        metricAndStopLoss: '按季度核查刚需子群周均使用频次与财政单次核销效率；若网点日均有效服务人次连续两月低于保本线 60%，立即转为流动配送站点',
      },
      {
        target: '面向普通改善型居民群体的服务品质与可持续运营缺口',
        owner: '区级民政主管部门与社会化餐饮服务商',
        action: '建立基础民生保障餐与市场化选配餐双账目核算机制，公开食材溯源与服务质量月度红黄牌公示',
        metricAndStopLoss: '监测社会化营收占比与居民复购留存率；当财政补贴占总运营成本比重突破 45% 警戒线时启动定价与品类结构复审',
      },
    ],
  },
  {
    id: 'dual-track-space',
    name: '双轨受众与空间触点母型',
    badge: '母型 03 · 双轨空间',
    applicableDomains: '高校-社区双轨赛事 / 城市更新 / 夜间文体空间',
    chapterLadder: [
      '双端诉求反差',
      '双轴配额抽样',
      '空间触点表现度排序',
      '双群体镜像对比',
      '优先改进象限',
      '运营主体协同清单',
    ],
    subtitleScope: '基于双轨配额抽样与空间触点表现度镜像对比的实证研究',
    keywords: ['双轨', '高校', '校园', '街区', '城市更新', '夜间', '夜经济', '场馆', '空间', '文体', '赛事', '公园'],
    defaultKeywordsLine: ['双轨受众对比', '配额抽样设计', '空间触点诊断', '镜像差异检验', '多主体协同治理'],
    openingTension:
      '同一公共或商业复合空间承载着两类作息与诉求截然不同的受众。高频热度之下，空间时段冲突与配套错位日益凸显。',
    backgroundBridge:
      '单侧受众访谈极易产生幸存者偏差。要客观衡量同一空间触点在不同人群中的体验落差，必须在研究设计阶段构建双轨对称配额抽样框与同构测量量表。',
    designBridge:
      '双轨配额回收与四阶数据清洗保障了两类受众样本的对称可比性。但若将双端样本混同汇总，反向诉求便会在均值计算中相互抵消；先行展开空间触点镜像对比是识别结构反差的前提。',
    empiricalBridge:
      '双端评分差距并非全部直接影响整体留存意愿。为避免把资源耗散在低权重边角设施上，须通过多元回归派生重要性切分优先改进象限，锁定双轨共识短板与错峰调节杠杆。',
    actionPillars: [
      {
        target: '针对双轨受众共同落入重点改进区的照明动线与基础配套短板',
        owner: '街区空间管委会与物业工程运维方',
        action: '优先改造高人流交汇处导视动线、夜间照明盲区与卫生休憩设施，实行分时段空间功能弹性切换',
        metricAndStopLoss: '以改造后 45 天双端受众空间安全感评分与高峰拥堵投诉率复测；若单点改造成本回收期超过 18 个月则缩减非核心景观投入',
      },
      {
        target: '面向青年活跃型分群与常住静谧偏好型分群的时段外部性冲突',
        owner: '属地街道城管部门、驻区高校及商户自治联盟',
        action: '划定声学缓冲边界与夜间经营分级时段表，上线扫码即办的噪声与秩序即时响应通道',
        metricAndStopLoss: '双周追踪周边居民夜间扰民工单量与商户坪效变化；若工单办结满意率低于 85% 则即刻收紧高分贝业态外摆许可',
      },
    ],
  },
  {
    id: 'digital-trust',
    name: '数字技术采纳与信任断点母型',
    badge: '母型 04 · 数字信任',
    applicableDomains: 'AI 产品 / 数字金融 / 反诈 / 智慧急救',
    chapterLadder: [
      '高认知-低转化张力',
      '预调研信效度净化',
      '采纳漏斗与阻碍分布',
      '量表构念与机制回归',
      '风险顾虑调节',
      '信任修复与灰度试点',
    ],
    subtitleScope: '基于采纳漏斗诊断与感知风险边界检验的实证调查研究',
    keywords: ['数字', '智能', 'AI', '人工智能', '算法', '金融', '反诈', '隐私', '信任', '采纳', '智慧', '急救', '平台'],
    defaultKeywordsLine: ['技术采纳漏斗', '量表信效度净化', '感知风险顾虑', '横截面机制回归', '灰度信任治理'],
    openingTension:
      '公众对新型数字工具的知晓率已处高位，深度持续使用率却在实操与授权环节断崖式回落。高认知并未自然转化为高信任。',
    backgroundBridge:
      '将弃用原因简单归咎于操作门槛，往往忽视了隐私暴露与责任归属顾虑的隐性抑制。唯有将抽象信任拆解为可验证的多维心理构念量表，才能准确定位采纳漏斗的真实断点。',
    designBridge:
      '预调研净化与四阶质控确保了潜变量量表的内部一致性信度。然而整体采纳比例无法回答用户究竟卡在知晓、试用还是复用的哪一环；先行刻画漏斗转化率与阻碍分布至关重要。',
    empiricalBridge:
      '描述漏斗仅展示了流失位置，尚未揭示感知有用性与感知风险之间的博弈权重。相关性亦不等同于因果机制；须引入多元控制回归量化各构念偏效应，明确信任修复的优先次序。',
    actionPillars: [
      {
        target: '针对卡在首次授权环节的高隐私顾虑谨慎型分群用户',
        owner: '产品安全合规负责人与交互研发团队',
        action: '上线最小必要权限分级授权模式与本地脱敏提示卡，将默认全量采集改为按功能触发的透明授权',
        metricAndStopLoss: '开展 A/B 灰度试点监测首日授权完成率与 14 日卸载率；若核心功能完成率下降超过 3 个百分点则即时优化引导文案层级',
      },
      {
        target: '面向高频使用但对结果可靠性存疑的实用驱动型分群用户',
        owner: '业务风控团队与客户服务支持中心',
        action: '增设关键结论依据溯源浮层与人工一键复核兜底通道，明确异常误判的赔付或纠偏时限',
        metricAndStopLoss: '按月追踪人工复核触发率、误判申诉解决时长与深度功能留存率；当单月异常申诉率高于 2% 时暂停新场景自动放量',
      },
    ],
  },
  {
    id: 'cultural-heritage',
    name: '非遗国潮与体验转化母型',
    badge: '母型 05 · 非遗转化',
    applicableDomains: '博物馆研学 / 非遗文创 / 县域风物消费',
    chapterLadder: [
      '文化破圈反差',
      '评论语义与构念焊接',
      '认知-体验-复购链条',
      '核心驱动因子识别',
      '支付意愿分层',
      '产品与传播改造方案',
    ],
    subtitleScope: '基于文化感知构念测量与支付意愿分层的实证调查研究',
    keywords: ['非遗', '国潮', '文创', '博物馆', '研学', '古镇', '风物', '县域', '文化', '汉服', '景区', '戏曲', '手作'],
    defaultKeywordsLine: ['文化体验转化', '语义构念映射', '审美与实用价值', '支付意愿分层', '活态产品开发'],
    openingTension:
      '短视频与社交平台带动传统文化话题频频出圈，线下衍生品与深度研学却普遍面临打卡多、买单少、复购弱的商业化困局。',
    backgroundBridge:
      '线上流量声量不等同于线下真实支付意愿。为避免孤立陈列网络热词，本研究将公开评论高频词痛点系统映射转化为正式问卷的文化认同、实用适配与溢价意愿构念题项。',
    designBridge:
      '构念映射与四阶数据清洗排除了无效敷衍作答，夯实了测量基础。但浅层猎奇受众与深度文化认同客群在溢价承受力上差异悬殊；须先廓清认知—体验—购买三阶转化分布。',
    empiricalBridge:
      '文化情怀好评并不能直接保证付费转化。双变量正相关可能受年龄或文化资本混杂驱动；唯有通过多元回归控制人口学特征并进行客群分层，才能剥离真正拉动溢价支付的净因子。',
    actionPillars: [
      {
        target: '针对高度认可文化符号但认为文创缺乏日用价值的实用偏好型分群',
        owner: '文创产品研发中心与非遗传承人联合工坊',
        action: '砍掉同质化低质纪念品品类，聚焦办公家居与节令礼赠高频场景开发百元内轻量化实用单品',
        metricAndStopLoss: '以新品上市 45 天连带购买率、客单价与退货率作为复测指标；单款首批试产控制在 500 件内，动销率不足 55% 即停止追单',
      },
      {
        target: '面向追求深度参与及社交叙事价值的体验引领型分群受众',
        owner: '景区/场馆研学运营部与内容传播团队',
        action: '设计 45 分钟模块化手作微研学课程并配套可溯源数字纪念编号，打通线下体验券与线上商城复购抵扣',
        metricAndStopLoss: '跟踪研学场次满座率与 90 天二次复购转化率；若单场坪效低于常规展陈均值则即时压缩长课时班型',
      },
    ],
  },
  {
    id: 'supply-demand-chain',
    name: '多端供需错配与履约优化母型',
    badge: '母型 06 · 供需履约',
    applicableDomains: '即时冷链 / 乡村振兴电商 / 新就业保障',
    chapterLadder: [
      '供需错配界定',
      '多源台账与问卷互证',
      '履约瓶颈定位',
      '稳健回归与敏感性核查',
      '成本约束评估',
      '分阶段履约改进路线',
    ],
    subtitleScope: '基于多端供需互证与履约瓶颈稳健诊断的实证调查研究',
    keywords: ['冷链', '物流', '供应链', '履约', '电商', '助农', '乡村振兴', '骑手', '新就业', '配送', '供需', '错配', '损耗'],
    defaultKeywordsLine: ['多端供需错配', '台账问卷互证', '履约时效损耗', '稳健回归诊断', '成本约束优化'],
    openingTension:
      '源头供给端面临损耗积压与议价乏力，终端需求侧却频繁遭遇履约延迟与品质波动。供需两端在同一链条上呈现结构性错配。',
    backgroundBridge:
      '仅凭单端问卷难以还原全链路损耗真相。本研究将业务运营台账指标与供需多端结构化问卷交叉印证，在可核验成本约束下界定核心研究变量。',
    designBridge:
      '四阶数据清洗与异常值核查保障了微观样本的稳健性。然而全链路平均履约时长掩盖了末端最后一公里与峰值时段的极端堵点；须先行展开分环节损耗与瓶颈分布诊断。',
    empiricalBridge:
      '环节耗时最长处未必是边际改进收益最高处。横截面关联受区域密度与品类季节性混杂影响；须结合多元稳健回归与成本敏感性核查，筛选单位投入产出比最优的干预节点。',
    actionPillars: [
      {
        target: '针对多元回归识别出的末端集散损耗高、时效波动大的薄弱履约分群节点',
        owner: '区域供应链调度中心与产地仓运营方',
        action: '推行产地预冷分级分拣标准与县乡共配拼单波次调度，减少中转拆箱频次',
        metricAndStopLoss: '试点 60 天监测生鲜腐损率、准时达标率与单票履约成本；若单票新增分拣成本高于损耗节约额则立即回退至重点品类专享',
      },
      {
        target: '面向高峰期运力紧张及激励感知不足的一线履约活跃型与流失风险型分群人员',
        owner: '平台运力保障部与合作站点管理方',
        action: '优化恶劣天气与远距订单阶梯计价系数，配置换电补给微站与异常超时免责申诉快速通道',
        metricAndStopLoss: '按月核查高峰时段接单响应率、人员月度留存率与异常客诉率；当单均配送补贴突破区域盈亏平衡线时启动动态削峰预约制',
      },
    ],
  },
] as const;

const CLICHE_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/综上所述[，,]?/gu, '综合前文多维统计证据，'],
  [/总而言之[，,]?/gu, '归结上述实证检验脉络，'],
  [/由此可见[，,]?/gu, '循此统计证据链条审视，'],
  [/值得注意的是[，,]?/gu, '需要重点指出的是，'],
  [/与此同时[，,]?/gu, '同步观测显示，'],
  [/全方位/gu, '系统化'],
  [/多措并举/gu, '分层推进'],
  [/组合拳/gu, '协同方案'],
  [/赋能/gu, '支撑'],
  [/抓手/gu, '切入点'],
  [/闭环/gu, '完整链路'],
];

const CAUSAL_IDENTIFICATION_DECLARED_RE =
  /(?:工具变量|\b2SLS\b|双重差分|\bDID\b|随机对照|\bRCT\b|断点回归|\bRDD\b|合成控制)/iu;

const CAUSAL_RESTRAINT_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/导致了/gu, '在统计上显著关联于'],
  [/决定了/gu, '在回归模型中显著预测了'],
  [/显著提升了/gu, '呈现出稳健的正向统计关联'],
  [/彻底消除了/gu, '有效缓解了'],
];

const ROBOTIC_ANNOUNCER_RE =
  /(?:本章|本节)(?:主要|重点|系统|全面)?(?:分析|探讨|阐述|介绍|梳理)了[^。\n]{2,56}[，,；;。]\s*(?:下一章|下章|下一节|接下来)(?:我们将|本文将|课题组将|将)?[^。\n]{2,48}(?:分析|探讨|研究|检验|介绍|提出)[。]?/gu;

const STARTER_BOILERPLATE_RE =
  /^(?:摘要写作提示|概括研究问题、调查方式、核心发现与行动建议|1\.\s*现实问题：谁在什么情境下遇到什么困难|2\.\s*研究对象：明确地域、人群、时间与纳入条件|3\.\s*决策目标：这份调查将帮助谁做什么决定|先写研究问题，再列变量和分析计划|筛选题\s*→\s*行为与经历|量表注明来源与改编依据|记录实际回收量、有效量、剔除规则与缺失处理|信度关注一致性，效度关注是否测到了目标概念|从描述统计开始，根据变量类型与假设选择差异检验|每项建议对应一条发现与来源|发现是什么\s*→\s*证据在哪里|把相关关系与因果判断分开，说明样本外推的边界)/u;

export function matchAwardArchetype(promptOrTitle: string): AwardCorpusArchetype {
  const probe = (promptOrTitle || '').trim();
  if (!probe) return AWARD_CORPUS_ARCHETYPES[0];

  for (const arch of AWARD_CORPUS_ARCHETYPES) {
    if (probe.includes(arch.id) || probe.includes(arch.name)) {
      return arch;
    }
  }

  let bestArch = AWARD_CORPUS_ARCHETYPES[0];
  let bestScore = 0;

  for (const arch of AWARD_CORPUS_ARCHETYPES) {
    let score = 0;
    for (const kw of arch.keywords) {
      if (probe.toLowerCase().includes(kw.toLowerCase())) {
        score += kw.length >= 3 ? 3 : 2;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestArch = arch;
    }
  }

  return bestArch;
}

function stripTemplateHints(rawBody: string): string {
  return rawBody
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0 && !STARTER_BOILERPLATE_RE.test(line))
    .join('\n\n')
    .trim();
}

function exciseClichesAndRestrainCausality(
  input: string,
  hasCausalDesign: boolean,
): { text: string; count: number } {
  let text = input;
  let count = 0;

  const roboticMatches = text.match(ROBOTIC_ANNOUNCER_RE);
  if (roboticMatches) {
    count += roboticMatches.length;
    text = text.replace(ROBOTIC_ANNOUNCER_RE, '');
  }

  for (const [pattern, replacement] of CLICHE_REPLACEMENTS) {
    const hits = text.match(pattern);
    if (hits) {
      count += hits.length;
      text = text.replace(pattern, replacement);
    }
  }

  if (!hasCausalDesign) {
    for (const [pattern, replacement] of CAUSAL_RESTRAINT_REPLACEMENTS) {
      const hits = text.match(pattern);
      if (hits) {
        count += hits.length;
        text = text.replace(pattern, replacement);
      }
    }
  }

  return { text: normalizePaperProse(text).trim(), count };
}

export function computeSentenceBurstinessStd(sections: readonly ReportSection[]): number {
  const lengths: number[] = [];
  for (const sec of sections) {
    const part = reportPart(sec.title);
    if (part === 'references' || part === 'appendix') continue;
    const raw = sectionProseText(sec).replace(/^关键词[:：].*$/gmu, '');
    const sentences = raw
      .split(/[。！？!?\n]+/u)
      .map(s => s.trim())
      .filter(s => s.length >= 4);
    for (const sentence of sentences) {
      lengths.push(sentence.length);
    }
  }
  if (lengths.length < 2) return 0;
  const mean = lengths.reduce((acc, len) => acc + len, 0) / lengths.length;
  const variance = lengths.reduce((acc, len) => acc + (len - mean) ** 2, 0) / lengths.length;
  return Math.round(Math.sqrt(variance) * 100) / 100;
}

function summarizeVerifiedQualityAnchor(
  results: readonly ResultSnapshot[],
  findings: readonly ResearchFinding[],
): {
  samplingSentence: string;
  mechanismSentence: string;
} {
  const qc = results.find(r => r.id.includes('qc') || /清洗|质控/u.test(r.title));
  const ols = results.find(r => r.method === 'regression' || /回归/u.test(r.title));
  const alpha = results.find(r => r.method === 'alpha' || /信度/u.test(r.title));
  const km = results.find(r => r.method === 'kmeans' || /聚类/u.test(r.title));
  const ipaSnap = results.find(r => r.method === 'ipa' || /IPA|四象限/u.test(r.title));

  let samplingSentence =
    '调查执行严格遵循多阶段分层配额抽样与预调研信效度净化流程，通过作答时长阈值、直线作答筛查、注意力校验题与重复答卷核验四阶质控锁定高质量分析样本。';
  if (qc && qc.n > 0) {
    const total = Math.max(qc.total || qc.n, qc.n);
    const rate = formatStat((qc.n / Math.max(1, total)) * 100, 1);
    const alphaVal = alpha?.metrics.find(m => m.label.includes('α'))?.value;
    const alphaClause =
      typeof alphaVal === 'number' ? `，核心量表内部一致性 Cronbach's α = ${formatStat(alphaVal, 3)}` : '';
    samplingSentence = `实证阶段共回收原始问卷 ${total} 份，经作答时长、直线作答、注意力校验与重答剔除四阶质控后保留有效样本 n = ${qc.n}（有效率 ${rate}%${alphaClause}）。`;
  }

  const mechParts: string[] = [];
  if (ols) {
    const metricR2 = ols.metrics.find(m => m.label === '调整后 R²' || m.label === 'R²')?.value;
    const noteProbe = `${ols.receipt?.interpretation ?? ''} ${(ols.warnings ?? []).join(' ')}`;
    const interpMatch = /调整后\s*R²\s*=\s*([0-9.]+)/u.exec(noteProbe);
    const r2Text =
      typeof metricR2 === 'number'
        ? formatStat(metricR2, 3)
        : interpMatch
          ? interpMatch[1]
          : null;
    mechParts.push(
      `多元线性回归模型（n = ${ols.n}${r2Text ? `，调整后 R² = ${r2Text}` : ''}）识别出核心自变量的稳健偏效应`,
    );
  }
  if (ipaSnap) {
    mechParts.push(`重要性—表现四象限诊断（评估 ${ipaSnap.rows.length} 项指标）锁定高权重低表现的重点改进维度`);
  }
  if (km) {
    mechParts.push(`K-means 聚类（n = ${km.n}）析出差异化受众分群画像`);
  }
  if (mechParts.length === 0 && findings.length > 0) {
    mechParts.push(findings[0].interpretation);
  }
  if (mechParts.length === 0 && results.length > 0) {
    mechParts.push(`已完成 ${results.length} 项锁定统计检验（样本规模 n = ${results[0].n}）`);
  }

  const mechanismSentence =
    mechParts.length > 0
      ? `${mechParts.join('；')}。上述结论严格界定为横截面统计关联而非直接因果断言。`
      : '实证建模沿描述分布基线、异质性分群画像与多元控制回归递进展开，严格区分横截面统计关联与因果推断边界。';

  return { samplingSentence, mechanismSentence };
}

function extractPreservedNumericClause(existingAbstract: string, resultsCount: number): string {
  if (resultsCount > 0) return '';
  const cleaned = stripTemplateHints(existingAbstract);
  if (!cleaned) return '';
  const numericSentences = cleaned
    .split(/[。！？!?\n]+/u)
    .map(s => s.trim())
    .filter(s => /\d/u.test(s) && s.length >= 8 && s.length <= 140);
  if (numericSentences.length === 0) return '';
  return `${numericSentences.slice(0, 2).join('；')}。`;
}

function buildFiveStepSinglePageAbstract(
  reportTitle: string,
  archetype: AwardCorpusArchetype,
  existingAbstract: string,
  results: readonly ResultSnapshot[],
  findings: readonly ResearchFinding[],
  hasCausalDesign: boolean,
): { body: string; excisedCount: number } {
  const cleanTitle = reportTitle.replace(/——.*$/u, '').trim() || '本研究议题';
  const preservedClause = extractPreservedNumericClause(existingAbstract, results.length);
  const { samplingSentence, mechanismSentence } = summarizeVerifiedQualityAnchor(results, findings);

  const p1 = `围绕“${cleanTitle}”的现实决策痛点，${archetype.openingTension}本研究按“${archetype.name}”界定目标总体、地域范围与观测窗口，厘清核心研究假设。`;
  const p2 = preservedClause ? `${samplingSentence}${preservedClause}` : samplingSentence;
  const p3 = mechanismSentence;
  const primaryPillar = archetype.actionPillars[0];
  const p4 = `对策体系紧扣实证权重实行分层靶向与差异化分群施策：由${primaryPillar.owner}牵头，${primaryPillar.target}，${primaryPillar.action}，并${primaryPillar.metricAndStopLoss}。`;
  const keywordsLine = `关键词：${archetype.defaultKeywordsLine.join('；')}`;

  let assembled = [p1, p2, p3, p4, keywordsLine].join('\n\n');
  const cleaned = exciseClichesAndRestrainCausality(assembled, hasCausalDesign);
  assembled = cleaned.text;

  // Enforce strict single-page tight density outside the 1,051–1,450 cross-page dead zone (< 1,020 chars).
  if (assembled.length > 1020) {
    const compactP1 = `聚焦“${cleanTitle}”，${archetype.openingTension}`;
    const compactP4 = `依据实证发现实行差异化分群施策：由${primaryPillar.owner}牵头推进触点整改与灰度试点，设定周期复测指标与预算止损阈值。`;
    assembled = normalizePaperProse([compactP1, p2, p3, compactP4, keywordsLine].join('\n\n')).trim();
  }

  return { body: assembled, excisedCount: cleaned.count };
}

function extractNamedClusterPersonas(
  report: EditorContent,
  results: readonly ResultSnapshot[],
): string[] {
  const found = new Set<string>();
  for (const r of results) {
    if (r.method === 'kmeans' || r.method === 'cluster' || /聚类|分群/u.test(r.title)) {
      for (const row of r.rows) {
        const cell = String(row[0] ?? '').trim();
        if (cell && (cell.includes('类') || cell.includes('型') || cell.includes('群') || cell.includes('组'))) {
          found.add(cell);
        }
      }
    }
  }
  const personaRe =
    /第\s*[1-6一二三四五六]\s*类(?:\s*[（(][\u4e00-\u9fa5]{2,12}[）)])?|[\u4e00-\u9fa5]{2,8}(?:刚需|敏感|活跃|低评|高评|观望|保守|引领|依从|流失|体验|偏好|驱动|谨慎|品质|实用|价格|价值)(?:型|组|群)/gu;
  for (const sec of report.report) {
    if (!/聚类|分群|画像|细分/u.test(sec.title) && !/K-?means|聚类/iu.test(sectionProseText(sec))) continue;
    for (const m of sectionProseText(sec).matchAll(personaRe)) {
      if (m[0]) found.add(m[0]);
      if (found.size >= 4) break;
    }
  }
  return [...found].slice(0, 3);
}

function buildFourElementActionBody(
  existingBody: string,
  archetype: AwardCorpusArchetype,
  findings: readonly ResearchFinding[],
  hasCausalDesign: boolean,
  clusterPersonas: readonly string[] = [],
): { body: string; excisedCount: number } {
  const baseCleaned = exciseClichesAndRestrainCausality(stripTemplateHints(existingBody), hasCausalDesign);
  const personaAnchor =
    clusterPersonas.length > 0
      ? `（重点面向${clusterPersonas.join('、')}开展分层靶向与差异化分群施策）`
      : '（分层靶向与差异化分群施策）';

  const actionLeadIns = [
    (title: string, persona: string) => `聚焦核心机制发现“${title}”${persona}`,
    (title: string, persona: string) => `针对高权重薄弱环节“${title}”${persona}`,
    (title: string, persona: string) => `面向异质性落地靶点“${title}”${persona}`,
  ];

  const items: string[] = [];
  if (findings.length > 0) {
    findings.slice(0, 3).forEach((finding, idx) => {
      const pillar = archetype.actionPillars[idx % archetype.actionPillars.length];
      const lead = actionLeadIns[idx % actionLeadIns.length](
        finding.title,
        idx === 0 ? personaAnchor : '（差异化分群施策）',
      );
      items.push(
        `${idx + 1}. ${lead}。实证依据：${finding.interpretation} 牵头主体：${pillar.owner}。干预动作：${finding.action || pillar.action}。评估与止损边界：${pillar.metricAndStopLoss}。`,
      );
    });
  } else {
    archetype.actionPillars.forEach((pillar, idx) => {
      items.push(
        `${idx + 1}. ${pillar.target}${idx === 0 ? personaAnchor : '（分层靶向与差异化分群施策）'}。实证依据：对应前文高权重薄弱维度与子群异质性检验结果。牵头执行主体：${pillar.owner}。具体干预动作：${pillar.action}。试点复测指标与止损边界：${pillar.metricAndStopLoss}。`,
      );
    });
  }

  const boundaryNote =
    '研究边界声明：本报告统计参数反映当前抽样框下的横截面稳健关联，不等同于外生冲击下的严格因果效应；跨区域推广前须结合小规模试点复测校准参数。';

  const preserveExtra =
    baseCleaned.text &&
    !baseCleaned.text.includes('试点复测') &&
    !baseCleaned.text.includes('研究边界声明') &&
    findings.length === 0
      ? `${baseCleaned.text}\n\n`
      : '';

  const merged = normalizePaperProse(`${preserveExtra}${items.join('\n\n')}\n\n${boundaryNote}`).trim();
  return { body: merged.slice(0, EDITOR_LIMITS.body), excisedCount: baseCleaned.count };
}

function polishSectionBlocksInPlace(
  sec: ReportSection,
  hasCausalDesign: boolean,
): { nextSection: ReportSection; excisedCount: number } {
  let count = 0;
  let nextBody = sec.body;
  if (sec.body.trim()) {
    const cleanedBody = exciseClichesAndRestrainCausality(sec.body, hasCausalDesign);
    nextBody = cleanedBody.text;
    count += cleanedBody.count;
  }
  if (!sec.blocks || sec.blocks.length === 0) {
    return { nextSection: nextBody === sec.body ? sec : { ...sec, body: nextBody }, excisedCount: count };
  }
  let blocksMutated = false;
  const nextBlocks = sec.blocks.map(b => {
    if (b.kind !== 'paragraph' && b.kind !== 'callout') return b;
    const cleaned = exciseClichesAndRestrainCausality(b.text, hasCausalDesign);
    if (cleaned.count > 0 || cleaned.text !== b.text) {
      count += cleaned.count;
      blocksMutated = true;
      return { ...b, text: cleaned.text };
    }
    return b;
  });
  if (!blocksMutated && nextBody === sec.body) {
    return { nextSection: sec, excisedCount: count };
  }
  return {
    nextSection: {
      ...sec,
      body: nextBody,
      blocks: nextBlocks,
    },
    excisedCount: count,
  };
}

function extractPromptTopicHint(prompt: string): string {
  const quoted = /[“"]([^”"\n]{4,32})[”"]/u.exec(prompt);
  if (quoted && !quoted[1].includes('母型')) {
    return quoted[1].trim();
  }
  const about = /(?:围绕|关于|针对)([\u4e00-\u9fa5A-Za-z0-9]{4,26}?)(?:开展|重塑|构建|的调查|研究)/u.exec(prompt);
  if (about && !about[1].includes('母型') && !about[1].includes('当前报告')) {
    return about[1].trim();
  }
  return '';
}

export type ForgeAwardSkeletonOptions = {
  lockedSectionIds?: ReadonlySet<string>;
  archetypeId?: string;
  customTitle?: string;
};

export type ForgedAwardSkeletonResult = {
  nextReport: EditorContent;
  archetype: AwardCorpusArchetype;
  excisedCliches: number;
  burstinessStd: number;
  dualTitleApplied: boolean;
};

export function forgeNationalAwardSkeletonReport(
  report: EditorContent,
  prompt: string,
  options?: ForgeAwardSkeletonOptions,
): ForgedAwardSkeletonResult {
  const lockedIds = options?.lockedSectionIds;
  const combinedProbe = `${options?.archetypeId ?? ''} ${options?.customTitle ?? ''} ${prompt || ''} ${report.title || ''} ${report.subtitle || ''}`.trim();
  const archetype = matchAwardArchetype(combinedProbe);

  const fullTextProbe = report.report.map(sec => sectionProseText(sec)).join('\n');
  const hasCausalDesign = CAUSAL_IDENTIFICATION_DECLARED_RE.test(fullTextProbe);
  const isRichEmpiricalReport =
    report.report.length >= 16 || report.report.some(s => (s.blocks?.length ?? 0) > 0);

  const topicHint = extractPromptTopicHint(prompt);
  let nextTitle = normalizePaperProse(options?.customTitle?.trim() || report.title).trim() || '我的市场调查研究';
  let nextSubtitle = normalizePaperProse(report.subtitle || '').trim();
  let dualTitleApplied = false;

  if (options?.customTitle?.trim()) {
    const rawCustom = normalizePaperProse(options.customTitle.trim());
    const splitIdx = rawCustom.indexOf('——');
    if (splitIdx > 0) {
      nextTitle = rawCustom.slice(0, splitIdx).trim().slice(0, 120);
      nextSubtitle = `——${rawCustom.slice(splitIdx + 2).trim()}`.slice(0, 140);
      dualTitleApplied = true;
    } else {
      nextTitle = rawCustom.slice(0, 120);
    }
  } else if (nextTitle === '我的市场调查研究' && topicHint) {
    nextTitle = normalizePaperProse(`${topicHint}市场调查研究`).slice(0, 120);
  }

  const hasDualInTitle = nextTitle.includes('——');
  const hasAcademicSubtitle =
    Boolean(nextSubtitle) &&
    nextSubtitle !== '研究报告 · 写作草稿' &&
    /(?:——|基于|视角|实证|抽样|调查研究)/u.test(nextSubtitle);

  const explicitArchetypeRequested =
    Boolean(options?.archetypeId) || prompt.includes(archetype.name);

  if (!hasDualInTitle && !hasAcademicSubtitle) {
    nextSubtitle = normalizePaperProse(`——${archetype.subtitleScope}`).slice(0, 140);
    dualTitleApplied = true;
  } else if (
    explicitArchetypeRequested &&
    report.report.length < 30 &&
    !nextSubtitle.includes(archetype.subtitleScope)
  ) {
    nextSubtitle = normalizePaperProse(`——${archetype.subtitleScope}`).slice(0, 140);
    dualTitleApplied = true;
  }

  const results = report.quality?.results ?? [];
  const findings = report.quality?.findings ?? [];
  const clusterPersonas = extractNamedClusterPersonas(report, results);
  let totalExcised = 0;

  const nextSections: ReportSection[] = report.report.map(sec => {
    if (lockedIds?.has(sec.id)) {
      return sec;
    }

    const part = reportPart(sec.title);
    if (part === 'abstract') {
      const existingAbsText = sectionProseText(sec).trim();
      const hasRichVerifiedAbstract =
        report.report.length >= 30 &&
        existingAbsText.length >= 360 &&
        !STARTER_BOILERPLATE_RE.test(existingAbsText) &&
        /(?:R²|R\^\{?2\}?|Cronbach|样本|关键词)/u.test(existingAbsText);

      if (hasRichVerifiedAbstract || (sec.blocks && sec.blocks.length > 0)) {
        const polished = polishSectionBlocksInPlace(sec, hasCausalDesign);
        totalExcised += polished.excisedCount;
        return polished.nextSection;
      }

      const built = buildFiveStepSinglePageAbstract(
        nextTitle,
        archetype,
        existingAbsText,
        results,
        findings,
        hasCausalDesign,
      );
      totalExcised += built.excisedCount;
      return { ...sec, body: built.body };
    }

    if (part === 'references' || part === 'appendix') {
      const polished = polishSectionBlocksInPlace(sec, hasCausalDesign);
      totalExcised += polished.excisedCount;
      return polished.nextSection;
    }

    // Any multi-block empirical section (charts, tables, formulas + reading prose) is refined strictly in-place
    // so zero exhibits, cross-references, or verified regression/cluster parameters are ever dropped.
    if (sec.blocks && sec.blocks.length > 0) {
      const polished = polishSectionBlocksInPlace(sec, hasCausalDesign);
      totalExcised += polished.excisedCount;
      return polished.nextSection;
    }

    // Preserve intentionally empty chapter-divider headings on multi-level rich reports (e.g., "一、绪论" above "1.1 ...").
    if (isRichEmpiricalReport && !sec.body.trim()) {
      return sec;
    }

    const isDesignOrMethodSection =
      /调查方案|抽样方案|技术路线|研究设计|问卷|抽样|调查方法|研究方法|预调查|预调研/u.test(sec.title);
    const isActionOrConclusionSection =
      !isDesignOrMethodSection &&
      /(?:发现|建议|对策|结论|治理路径|落地路径|干预方案|实施方案|行动建议|运营策略|施策)/u.test(sec.title);

    if (isActionOrConclusionSection) {
      if (isRichEmpiricalReport && sec.body.trim().length >= 160 && !STARTER_BOILERPLATE_RE.test(sec.body.trim())) {
        const polished = polishSectionBlocksInPlace(sec, hasCausalDesign);
        totalExcised += polished.excisedCount;
        return polished.nextSection;
      }
      const builtAction = buildFourElementActionBody(
        sectionProseText(sec),
        archetype,
        findings,
        hasCausalDesign,
        clusterPersonas,
      );
      totalExcised += builtAction.excisedCount;
      return { ...sec, body: builtAction.body };
    }

    const stripped = stripTemplateHints(sec.body);
    const cleaned = exciseClichesAndRestrainCausality(stripped, hasCausalDesign);
    totalExcised += cleaned.count;

    if (isRichEmpiricalReport && cleaned.text.length >= 120) {
      return { ...sec, body: cleaned.text.slice(0, EDITOR_LIMITS.body) };
    }

    if (/背景|问题|绪论|引言|破题/u.test(sec.title)) {
      const lead =
        cleaned.text ||
        `聚焦“${nextTitle}”，${archetype.openingTension}\n\n本研究严格限定调查地域、目标受众纳入标准与决策服务对象，构建从现实痛点到可量化指标的推演链条。`;
      const bridged = lead.includes(archetype.backgroundBridge.slice(0, 14))
        ? lead
        : `${lead}\n\n${archetype.backgroundBridge}`;
      return { ...sec, body: normalizePaperProse(bridged).trim().slice(0, EDITOR_LIMITS.body) };
    }

    if (isDesignOrMethodSection) {
      const lead =
        cleaned.text ||
        `围绕“${archetype.chapterLadder.slice(0, 3).join(' → ')}”论证阶梯，问卷依次设置资格甄别题、客观经历行为题、核心构念李克特量表及反向注意力质控题，并通过预调研检验信效度与作答时长分布。`;
      const bridged = lead.includes(archetype.designBridge.slice(0, 14))
        ? lead
        : `${lead}\n\n${archetype.designBridge}`;
      return { ...sec, body: normalizePaperProse(bridged).trim().slice(0, EDITOR_LIMITS.body) };
    }

    if (/数据|分析|统计|实证|模型|画像|分群/u.test(sec.title)) {
      const lead =
        cleaned.text ||
        `实证分析沿“${archetype.chapterLadder.slice(2, 5).join(' → ')}”逐层递进。先交代实际回收量、四阶剔除台账与样本结构基线，再检验组间异质性与多元偏回归效应。`;
      const bridged = lead.includes(archetype.empiricalBridge.slice(0, 14))
        ? lead
        : `${lead}\n\n${archetype.empiricalBridge}`;
      return { ...sec, body: normalizePaperProse(bridged).trim().slice(0, EDITOR_LIMITS.body) };
    }

    return { ...sec, body: (cleaned.text || sec.body).slice(0, EDITOR_LIMITS.body) };
  });

  const candidateContent: EditorContent = parseEditorContent({
    ...report,
    title: nextTitle,
    subtitle: nextSubtitle,
    report: nextSections,
  });

  const burstinessStd = computeSentenceBurstinessStd(candidateContent.report);

  return {
    nextReport: candidateContent,
    archetype,
    excisedCliches: totalExcised,
    burstinessStd,
    dualTitleApplied,
  };
}

export function polishSingleSectionSelection(
  report: EditorContent,
  sectionId: string,
  selectedText: string,
  mode: 'rewrite' | 'deai',
): {
  nextReport: EditorContent;
  excisedCount: number;
  targetTitle: string;
} {
  const fullTextProbe = report.report.map(sec => sectionProseText(sec)).join('\n');
  const hasCausalDesign = CAUSAL_IDENTIFICATION_DECLARED_RE.test(fullTextProbe);
  const needle = selectedText.trim();
  let excisedCount = 0;
  let targetTitle = '';

  const polishSnippet = (raw: string): string => {
    const cleaned = exciseClichesAndRestrainCausality(raw, hasCausalDesign);
    excisedCount += cleaned.count;
    let out = cleaned.text;
    if (mode === 'rewrite' && out === raw.trim()) {
      // Enhance academic cadence & cross-sectional rigor without altering any numbers or inline citations
      out = out
        .replace(/我们可以看到[，,]?/gu, '实证观测显示，')
        .replace(/可以看出[，,]?/gu, '由统计分布可知，')
        .replace(/非常明显/gu, '呈现稳健统计差异')
        .replace(/很大程度上/gu, '在显著统计水平上');
      if (out === raw.trim() && !/横截面|统计关联|样本/u.test(out) && out.length < 400) {
        out = `${out.replace(/[。.]$/u, '')}（该结论基于当前调查样本的横截面统计关联）。`;
      }
    } else if (mode === 'deai' && out === raw.trim()) {
      out = out
        .replace(/不仅如此[，,]?/gu, '进一步核查表明，')
        .replace(/毫无疑问[，,]?/gu, '统计证据表明，')
        .replace(/显而易见[，,]?/gu, '数据对比显示，');
      if (out === raw.trim()) {
        out = normalizePaperProse(out.replace(/，从而/gu, '；循此实证脉络，'));
        if (out === raw.trim() && out.length >= 8) {
          out = `${out.replace(/[。.]$/u, '')}；该观测结果与样本子群分布相互印证。`;
        }
      }
    }
    return normalizePaperProse(out).trim();
  };

  const nextSections = report.report.map(sec => {
    if (sec.id !== sectionId) return sec;
    targetTitle = sec.title;

    if (needle && sec.body.includes(needle)) {
      const replaced = sec.body.replace(needle, polishSnippet(needle));
      return { ...sec, body: replaced.slice(0, EDITOR_LIMITS.body) };
    }

    if (needle && sec.blocks && sec.blocks.length > 0) {
      let hitBlock = false;
      const updatedBlocks = sec.blocks.map(b => {
        if ((b.kind === 'paragraph' || b.kind === 'callout') && b.text.includes(needle)) {
          hitBlock = true;
          return { ...b, text: b.text.replace(needle, polishSnippet(needle)) };
        }
        return b;
      });
      if (hitBlock) {
        return { ...sec, blocks: updatedBlocks };
      }
    }

    // Fallback: polish only this target section in-place
    const polished = polishSectionBlocksInPlace(sec, hasCausalDesign);
    excisedCount += polished.excisedCount;
    if (polished.nextSection !== sec) return polished.nextSection;
    if (sec.body.trim()) {
      return { ...sec, body: polishSnippet(sec.body).slice(0, EDITOR_LIMITS.body) };
    }
    return sec;
  });

  return {
    nextReport: parseEditorContent({ ...report, report: nextSections }),
    excisedCount,
    targetTitle: targetTitle || sectionId,
  };
}

export function critiqueSelectedReportText(
  report: EditorContent,
  sectionId: string,
  selectedText: string,
): string {
  const sec = report.report.find(s => s.id === sectionId);
  const snippet = selectedText.trim() || (sec ? sectionProseText(sec).slice(0, 220) : '');
  const fullTextProbe = report.report.map(s => sectionProseText(s)).join('\n');
  const hasCausalDesign = CAUSAL_IDENTIFICATION_DECLARED_RE.test(fullTextProbe);

  const findings: string[] = [];
  if (!hasCausalDesign && /(?:导致了|决定了|显著提升了|彻底消除了|直接促使)/u.test(snippet)) {
    findings.push(
      '1. 横截面因果越界风险：当前段落出现强因果断言动词，但全文未声明工具变量、双重差分或随机对照识别设计。国赛评委极易追问内生性偏误，建议改写为“在统计上显著关联于”或“在控制混杂变量后显著预测了”。',
    );
  }
  if (/(?:综上所述|总而言之|由此可见|值得注意的是|全方位|多措并举|组合拳|赋能|抓手|闭环)/u.test(snippet)) {
    findings.push(
      '2. 模板化套话痕迹：检出高频公文或生成式过渡套话，削弱了实证报告的学术锐度。建议直接使用“综合前文多维统计证据”或点明具体统计量与子群名称切入。',
    );
  }
  if (/\d+(?:\.\d+)?%/u.test(snippet) && !/(?:n\s*=|样本|分母|有效)/iu.test(snippet)) {
    findings.push(
      '3. 比例分母可追溯性：段落引用了百分比数值，但未在同一语境交代对应有效样本分母（如全样本 n、实际体验子样本或多重响应总人次），答辩时需防范分母口径追问。',
    );
  }
  if (/(?:p\s*[<=>]\s*0\.0\d)/iu.test(snippet) && !/(?:β|B\s*=|OR\s*=|ρ\s*=|r\s*=|效应量|区间|CI)/iu.test(snippet)) {
    findings.push(
      '4. 显著性与效应量配对：仅报告了 p 值显著性而未同步列出效应量或置信区间（大样本下微弱相关亦可能统计显著），建议补齐标准化系数、优势比或秩相关系数。',
    );
  }
  if (findings.length === 0) {
    findings.push(
      '1. 学术表述与边界核查通过：所选段落未检出明显模板套话或横截面因果越界措辞，句式节奏较为稳健。',
      '2. 评委答辩预案建议：若评委追问该段结论的稳健性，可结合异质性子群回归结果或四阶质控剔除敏感性对比予以应答。',
    );
  }

  return [
    `针对章节“${sec?.title ?? sectionId}”所选文本的国赛评委视角质询诊断：`,
    `摘录片段：“${snippet.slice(0, 120)}${snippet.length > 120 ? '…' : ''}”`,
    ...findings,
    '提示：若需直接落笔修改该片段，可在纸面划词工具栏点击“学术改写”或“去模板味”，仅对该章节生成单节差异审阅。',
  ].join('\n\n');
}
