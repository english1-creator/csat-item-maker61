const testItems = [
  { id: "a", type: "grammar", typeLabel: "어법", passage: "", result: {
    question: "다음 글의 밑줄 친 부분 중, 어법상 틀린 것은?", points: 3,
    modified_passage: "To understand how breathing affects athletic performance, we first need to understand how the body makes energy. There are two options: with oxygen, and without it, [①which] is called anaerobic respiration. It's quicker and easier for our bodies [②to access]. But anaerobic energy is inefficient & can be toxic, [③creating] too much lactic acid <sometimes>. This explains why the first few minutes of an intense workout [④is] often so miserable. After we're [⑤warmed] up, exercise feels easier.\n* aerobic respiration: 유산소 호흡 ** lactic acid: 젖산",
    options: ["①","②","③","④","⑤"], answer: "④", answer_detail: "is → are (주어 the first few minutes)", explanation: "핵심 주어는 minutes이므로 복수 동사 are가 와야 한다.\n나머지는 모두 어법상 적절하다." } },
  { id: "b", type: "blank", typeLabel: "빈칸추론", result: {
    question: "다음 글의 빈칸에 들어갈 말로 가장 적절한 것은?", points: 3,
    modified_passage: "When we focus on the obvious aspects of media, we miss the changes that [BLANK]. Most of us notice the obvious aspects of a new medium while missing the more subtle aspects. The effects of the microwave oven on family life were not anticipated.",
    options: ["accumulate over time but are not apparent day to day", "② spread rapidly", "occur only in families", "are easily predicted", "reduce convenience"], answer: "accumulate over time but are not apparent day to day", explanation: "해설" } },
  { id: "c", type: "insertion", typeLabel: "문장 삽입", result: {
    question: "글의 흐름으로 보아, 주어진 문장이 들어가기에 가장 적절한 곳은?",
    insertion_sentence: "As these communities grew in size, though, the inadequacies of this system would become evident.",
    modified_passage: "To harness the full potential of units of measurement, we need some consistency. {①} Subjective measures contain useful knowledge. {②} Porter describes measurement as a technology of distance. {③} In the earliest societies, definitions might be shared within a single settlement. {④} Imagine a disagreement over trade or tribute. {⑤}",
    options: ["①","②","③","④","⑤"], answer: "④", explanation: "" } },
  { id: "d", type: "irrelevant", typeLabel: "무관한 문장", result: {
    question: "다음 글에서 전체 흐름과 관계 없는 문장은?",
    modified_passage: "Progressive educators are developing curricula to teach attention literacy. {①} This means helping students recognize designs that distract them. {②} Classes now include recognizing clickbait. {③} Social media companies earn billions every year. {④} A student might track how often they check their phone. {⑤} Another lesson might unpack app design.",
    options: ["①","②","③","④","⑤"], answer: "③", explanation: "" } },
  { id: "e", type: "ordering", typeLabel: "글의 순서", result: {
    question: "주어진 글 다음에 이어질 글의 순서로 가장 적절한 것은?", points: 3,
    passage_structure: { intro: "Museums have their origins in the collections of the wealthy.", A: "The collection indexed its proprietor's access to hidden meaning.", B: "Historically, they displayed the wealth of the collector, but also his cognitive power.", C: "Paying their respects to the collection, outsiders acknowledged the status of the collector." },
    options: ["(A) - (C) - (B)", "(B) - (A) - (C)", "(B) - (C) - (A)", "(C) - (A) - (B)", "(C) - (B) - (A)"], answer: "(B) - (A) - (C)", explanation: "" } },
  { id: "f", type: "summary", typeLabel: "요약문", result: {
    question: "다음 글의 내용을 한 문장으로 요약하고자 한다. 빈칸 (A), (B)에 들어갈 말로 가장 적절한 것은?",
    modified_passage: "Some psychologists see crowding as neutral rather than invariably negative.",
    summary_sentence: "Crowding tends to [BLANK_A] people's existing moods rather than [BLANK_B] them.",
    options: ["(A) intensify …… (B) reverse", "(A) weaken …… (B) reverse", "(A) intensify …… (B) create", "(A) hide …… (B) reveal", "(A) reflect …… (B) erase"], answer: "(A) intensify …… (B) reverse", explanation: "" } },
  { id: "g", type: "implication", typeLabel: "함축의미", result: {
    question: "밑줄 친 dragging an anchor가 다음 글에서 의미하는 바로 가장 적절한 것은? [3점]",
    modified_passage: "Holding on to the sealed box today is less like safeguarding an asset and more like [TARGET:dragging an anchor]. The companies moving fastest are opening it.",
    options: ["① slowing progress by clinging to closed data", "② protecting assets", "③ sharing data recklessly", "④ ignoring customers", "⑤ selling data"], answer: "① slowing progress by clinging to closed data", explanation: "" } },
];
