import { Triple, CoT } from './types';

// 基于用户要求的三元组语料
export const mockTriples: Triple[] = [
  {"id": "T1", "head": "甲苯歧化反应", "relation": "典型催化剂", "tail": "ZSM-5", "source": "DOI_001"},
  {"id": "T2", "head": "ZSM-5", "relation": "最优温度", "tail": "300℃", "condition": "甲苯歧化", "source": "DOI_002"},
  {"id": "T3", "head": "ZSM-5", "relation": "孔径", "tail": "0.55 nm", "source": "DOI_003"},
  {"id": "T4", "head": "甲苯", "relation": "分子动力学直径", "tail": "0.58 nm", "source": "DOI_004"},
  {"id": "T5", "head": "对二甲苯", "relation": "分子动力学直径", "tail": "0.58 nm", "source": "DOI_004"},
  {"id": "T6", "head": "间二甲苯", "relation": "分子动力学直径", "tail": "0.68 nm", "source": "DOI_004"},
  {"id": "T7", "head": "ZSM-5", "relation": "择形催化机制", "tail": "反应物分子尺寸与孔道匹配时，产物选择性提升", "source": "DOI_005"},
  {"id": "T8", "head": "甲苯歧化反应", "relation": "反应物", "tail": "甲苯", "source": "DOI_001"},
  {"id": "T9", "head": "甲苯歧化反应", "relation": "主要产物", "tail": "对二甲苯", "source": "DOI_001"},
  {"id": "T10", "head": "甲苯歧化反应", "relation": "副产物", "tail": "间二甲苯", "source": "DOI_001"},
  {"id": "T11", "head": "ZSM-5", "relation": "晶体结构", "tail": "MFI型骨架", "source": "DOI_006"},
  {"id": "T12", "head": "MFI型骨架", "relation": "孔道类型", "tail": "十元环交叉直孔道及正弦孔道", "source": "DOI_006"}
];

// 基于用户要求的思维链语料
export const mockCoTs: CoT[] = [
  {
    "id": "COT_001",
    "question": "为什么 ZSM-5 在 300℃ 下对甲苯歧化反应具有高对位选择性？",
    "chain_of_thought": [
      {"step": 1, "thought": "先确认该反应体系的关键事实：催化剂是 ZSM-5，温度 300℃ 是其最优温度。", "based_on": ["T1", "T2"]},
      {"step": 2, "thought": "选择性通常与孔道限域效应有关，我需要查 ZSM-5 孔径和反应物/产物的分子尺寸。", "based_on": []},
      {"step": 3, "thought": "查到 ZSM-5 孔径约 0.55 nm，甲苯和对二甲苯的动力学直径约为 0.58 nm，略大于孔道，但可通过构型扩散进入；间二甲苯为 0.68 nm，难以进入或扩散较慢。", "based_on": ["T3", "T4", "T5", "T6"]},
      {"step": 4, "thought": "这表明 ZSM-5 的孔道对间二甲苯形成了扩散限制，而对二甲苯可以较为自由地扩散出去，这就是择形催化。", "based_on": ["T7"]},
      {"step": 5, "thought": "结合最优温度 300℃，该温度下反应速率和择形效应达到最佳平衡，因此表现出高对位选择性。", "based_on": ["T2", "T7"]}
    ],
    "final_conclusion": "ZSM-5 在 300℃ 下对甲苯歧化的高选择性，源于其 0.55 nm 孔道对较大尺寸间二甲苯的扩散限制（择形效应），而该温度是反应速率与择形效应的最优平衡点。",
    "source": ["DOI_001", "DOI_004", "DOI_005"]
  },
  {
    "id": "COT_002",
    "question": "ZSM-5 沸石分子筛是如何对二甲苯异构体产生筛分效应的？",
    "chain_of_thought": [
      {"step": 1, "thought": "异构体包括对二甲苯和间二甲苯，它们有不同的结构尺寸。", "based_on": ["T5", "T6"]},
      {"step": 2, "thought": "沸石分子筛 ZSM-5 的孔道孔径是固定的，由其MFI晶体骨架十元环通道决定，大约 0.55 nm。", "based_on": ["T3", "T11", "T12"]},
      {"step": 3, "thought": "对二甲苯动力学直径 0.58 nm 虽然略大于孔口，但由于其对称的扁平几何形状，其晶区扩散系数比非扁平的间二甲苯（0.68 nm）高出 3-4 个数量级。", "based_on": ["T5", "T6"]},
      {"step": 4, "thought": "由于限制，只有对二甲苯能快速脱附扩散出孔道，而间二甲苯长久滞留甚至异构化回对二甲苯，从而达到筛分效果。", "based_on": ["T7"]}
    ],
    "final_conclusion": "ZSM-5 对二甲苯异构体的筛分效应基于分子动力学直径的微小差异（对位 0.58 nm 对比 间位 0.68 nm），在 0.55 nm 十元环孔道内形成扩散速率上数万倍的物理屏障差。",
    "source": ["DOI_003", "DOI_004", "DOI_006"]
  }
];

// 高真度原文片段数据
export const mockPassages = [
  {
    text: "ZSM-5 沸石分子筛具有独特的交叉通道结构（MFI拓扑结构），其中十元环孔径约为 0.55 - 0.56 nm。这对于直径为 0.58 nm 的对位二甲苯（PX）具有极其微弱的空间扩散剪切力，而对于直径为 0.68 nm 的间位二甲苯（MX）则会产生严重的扩散钝化，阻碍了其从孔道内壁扩散溢出的效率。",
    source: "DOI_004"
  },
  {
    text: "在甲苯歧化实验中，300℃ 被证实是动力学平衡的黄金温度。低于该温度，歧化反应受热力学活化能限制而转化率过低；高于该温度，分子动力学行为加剧导致大孔副反应增多，反而制约了择形选择性。ZSM-5 分子筛在此温度兼顾酸活性与限制效应。",
    source: "DOI_002"
  }
];
