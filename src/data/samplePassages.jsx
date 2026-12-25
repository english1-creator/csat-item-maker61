import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { sanitizeInputText } from "../runtime/artifactBridge.jsx"; // @split-import
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   5. AUTHENTIC PAST-EXAM SAMPLE PASSAGES (2026 9월 고1·고2 학평 & 2027 대수능)
   ═══════════════════════════════════════════════════════════════════════════ */
const SAMPLES_BY_GRADE = {
  1: {
    default: `It’s important for humans to have many kinds of minds, because variation is critical for the survival of a species. One of Charles Darwin’s greatest insights was that variation is a prerequisite for natural selection to work. Think about it: If there’s a huge change in the environment, like a catastrophic drop in the food supply or a big increase in temperature, a species without much variation might be completely wiped out. A species with great variation will more likely have some survivors after any catastrophe ― the members who are well suited for the new environment. Darwin observed variation in the bodies of animals, and the same principle applies to human minds. If we all had the same kind of mind ― if there were only one human nature ― then when disaster struck, we might become extinct. Thankfully, our species has many kinds of minds, both within a single culture and across cultures, so we’re less likely to be wiped out. This variation preserves the evolvability of our species.\n* prerequisite: 선행 조건 ** catastrophe: 재앙`,
    blank: `One of the most fascinating and empowering insights in Stoic philosophy is that our emotions are not random; they arise from our judgments. This may sound surprising, especially if you’ve ever felt overwhelmed by anger, fear, or sadness. But the Stoics taught that emotions aren’t just automatic reactions. They’re shaped by how we interpret events. Here’s how it works: something happens, you interpret what it means, and that interpretation triggers an emotional response. For example: If someone criticizes you, you may feel angry not due to the words themselves but because you perceive the comment as unfair or threatening. If you lose a job, you might feel devastated not simply because of the job loss but because you believe it defines your worth or future. Change the judgment, and you change the emotion. This doesn’t mean suppressing how you feel; it means examining the story you tell yourself and choosing one that serves you better.\n* devastate: 망연자실하게 하다 ** suppress: 억누르다`,
    grammar: `To understand how breathing affects athletic performance, we first need to understand how the body makes energy from air and food. There are two options: with oxygen, a process known as aerobic respiration, and without it, [①which] is called anaerobic respiration. Anaerobic energy is generated only with glucose (a simple sugar), and it’s quicker and easier for our bodies [②to access]. It’s a kind of backup system and turbo boost when the body doesn’t have enough oxygen. But anaerobic energy is inefficient and can be toxic, [③creating] too much lactic acid. The sickness, muscle weakness, and sweating you experience after you’ve pushed it too hard at the gym is the feeling of anaerobic overload. This process explains why the first few minutes of an intense workout [④is] often so miserable. Our lungs and respiratory system haven’t caught up to supply the oxygen our bodies need, and so the body has to use anaerobic respiration. This also explains why, after we’re [⑤warmed] up, exercise feels easier. The body has switched from anaerobic to aerobic respiration.\n* aerobic respiration: 유산소 호흡 ** lactic acid: 젖산`,
    vocabulary: `Keep your paragraphs short. Writing is [①visual] ― it catches the eye before it has a chance to catch the brain. Short paragraphs put air around what you write and make it look [②inviting], whereas a long chunk of type can discourage a reader from even starting to read. Newspaper paragraphs should be only two or three sentences long; newspaper type is set in a narrow width, and the inches quickly add up. You may think such frequent paragraphing will [③damage] the development of your point. Obviously The New Yorker is obsessed by this fear ― a reader can go for miles without relief. Don’t worry; the gains far outweigh the hazards. But don’t go too far. A succession of tiny paragraphs is as [④annoying] as a paragraph that’s too long. I’m thinking of all those tiny paragraphs ― verbless wonders ― written by modern journalists trying to make their articles quick ’n’ easy. Actually they make the reader’s job [⑤easier] by chopping up a natural train of thought.\n* type: 활자 ** hazard: 위험성`,
    ordering: `The central concerns of mathematics are not numbers, but patterns, structures, symmetries and connections. Take, for example, the Sudoku puzzles that appear daily in newspapers. The objective is to complete a 9 × 9 grid, starting from a few given numbers or clues, while ensuring that each row, each column and each 3 × 3 block contains all the digits from 1 to 9 once and only once. But the numerical values of the digits are irrelevant; what is important is that there are nine distinct symbols. They could be nine letters or nine shapes. It’s the pattern that matters. One Irish daily paper publishes these puzzles with the statement ‘There’s no maths involved, simply use reasoning and logic!’ It seems that even the idea that something might be spoiled by mathematics is enough to scare off potential solvers! Could you imagine the promotion of an exhibition in the National Gallery with the slogan ‘No art involved, just painting and sculpture’? If you can do Sudoku, you can do maths!\n* symmetry: 대칭 ** grid: 격자`,
    insertion: `To harness the full potential of units of measurement, we need some degree of consistency. Subjective measures contain useful knowledge, but this can be difficult to share, based as it is on an individual’s experience. The historian of science Theodore M. Porter describes measurement as a ‘technology of distance’: a tool that uses shared rules to bridge differences of culture and geography, allowing for the exchange of information. Following this logic, if measurement is another sort of language, then just as with words, individual units need reliable definitions in order to communicate. In the earliest societies, these definitions might need to be shared no more widely than a single settlement, meaning that the definition can be no more complex than knowing that a unit was equal to a certain body part. As these communities grew in size, though, the inadequacies of this system would become evident. Imagine a disagreement over trade or tribute: it is a moment of conflict that demands greater consistency in measurement.\n* harness: 이용하다 ** tribute: 조공`,
  },
  2: {
    default: `Progressive educators and librarians are developing curricula to teach what we might call attention literacy. This means helping students recognize, for example, how the architecture of a social media feed or a news site is deliberately designed to distract or provoke them. Classes in media literacy traditionally cover how to evaluate the credibility of sources ― now they also include recognizing clickbait, understanding the role of algorithms in what content is served up, and observing one’s own patterns of distraction. A student might be tasked with tracking how many times they switch tasks or check their phone in an hour of homework, to raise self-awareness about fragmentation. Another lesson might involve unpacking the design of popular apps: Why does an app use infinite scrolling instead of pages? Why do notifications appear with specific colors and sounds? By treating these as deliberate design choices (often rooted in psychology and profit motives), young people become more critical users rather than passive consumers.`,
    blank: `When we focus on the obvious aspects of media, we miss the changes that accumulate over time but are not apparent day to day. Most of us notice the obvious aspects of a new medium or technology while missing the more subtle aspects. Take, for example, the microwave oven. It was introduced in the early 1980s and revolutionized food preparation. Traditionally, one person spent the better part of an afternoon fixing an evening meal for a family. Now, it was possible to prepare foods very quickly, and this shortening of preparation time was liberating for the cooks in the family, most of whom tended to be women. But the short-term, obvious implications of greater convenience made it easy to overlook the long-term implications of no longer having one person fix food for the family to eat together at an evening meal. As time went on, fewer and fewer families sat down together to eat dinner. Meals that took a long time to prepare became a luxury of the past, except perhaps for special occasions. The effects of the microwave oven on family life were not anticipated and would have been difficult to foresee.`,
    grammar: `Capitalism is not a system where cash is everywhere but rather [①one] in which islands of cash exchange exist within oceans of cheap ― or potentially cheap ― natures. [②Reproducing] life within the cash nexus is expensive, and it grows more expensive over time. Workers’ wages can be frozen, even rolled back, but in the end inequality leads to crises of the kind we’ve recently seen [③bring] about populist protests in the United States and the United Kingdom. Workers demand dignity, and their labor becomes expensive. Production processes burn through an island, and energy is no longer cheap. The climate changes, and crops can no longer grow as [④abundantly] as they once did. Frontiers are so important in these processes because they offer places [⑤which] the new cheap things can be seized ― and the cheap work of humans and other natures can be forcefully taken.\n* cash nexus: 현금 거래 관계`,
    vocabulary: `Some people are more likely to cheat and steal after purchasing “eco-friendly” products, probably because they feel licensed to do so since they morally account the “eco-friendly” choice as a “good” deed. Moral licensing has also been [①observed] in the context of cooperation for the good of the environment. When people are reminded of deeds they have done that they know were harmful to the environment, they might be left with a feeling of “eco-guilt.” People who experience eco-guilt seek pro-environmental actions to compensate for this guilt and [②restore] balance. In their search for such a balance, people are [③reluctant] to believe in “quick-fixes,” because they want to re-establish the moral balance and escape the guilt as quickly and easily as possible. In the same way that people may change their attitudes to reduce inconsistencies between attitudes and behavior, people may also change their [④evaluation] of past environmentally burdening behaviors and future environmentally friendly behaviors. For instance, people are [⑤more] likely to sign a petition addressing environmental damage after viewing evidence of human-caused environmental damage.\n* petition: 청원서`,
    ordering: `The ability to select a set of surroundings suitable for foraging, shelter from predators, and the availability of mates is one of the most important determinants of biological success ― measured as survival to reproductive age and the production of offspring. Many studies have shown that not only do animals have a remarkable ability to seek out the best available locations for the necessities of life, but that they are able to anticipate how a setting will serve their future needs. For example, the black-throated green warbler, a small songbird that nests in spruce forests of eastern North America, establishes territories preferentially among the red spruce trees early in the summer months, even though these trees offer less food than the neighboring white spruce trees. Later, though, when nests are built and hungry baby birds need nourishment, it is the red spruce forest that offers the easier pickings. Somehow, the warbler has been guided to settle in locations that will suit its future parenting needs better than its present ones.\n* forage: 먹이를 찾아다니다 ** spruce: 가문비나무`,
    insertion: `Environmental psychologists make a distinction between the physical measurement of density (how many people are in a particular space) and crowding (the psychological feeling of not having enough space). Usually, high density is needed for the phenomenon of crowding, which makes people experience sensory overload, a lack of control, and rising stress and anxiety. However, some psychologists see crowding as neutral rather than invariably negative, and believe that people’s moods and behaviors intensify as density increases. So if an individual is looking forward to a concert, say, the feeling of crowding enhances their enjoyment of the performance. But if they are dreading an event, crowding will make the person’s experience of it even worse. Put into a community setting, crowding may accentuate the dominant behavior ― an aggressive group may turn violent as density rises. Conversely, creating positive social spaces such as parks and pedestrian areas in high-density urban environments may help to lift the general mood and defuse tension.\n* accentuate: 두드러지게 하다 ** defuse: 완화하다`,
  },
  3: {
    default: `For decades, companies have treated data like a sealed box ― valuable, private, and tightly protected. That instinct made sense. What was inside the box ― customer histories, operational insights, proprietary knowledge ― represented control and competitive advantage. In an industrial economy, owning data was power. But in the Intelligence Age, that logic is becoming an obstacle. Value no longer comes primarily from keeping information but from connecting it ― across functions, partners, and ecosystems ― to enable learning and action in real time. Holding on to the sealed box today is less like safeguarding an asset and more like dragging an anchor. The companies moving fastest are not just opening the box. They are doing something more deliberate: opening it just enough to allow data to move, combine, and learn ― securely, selectively, and with purpose. The objective is not openness for its own sake but smart connection to gain an edge.`,
    blank: `The obvious answer to the question of what a man should learn has already been taught to us by anthropologists. Evidently, what is needful to learn in one society is not necessarily needful in another. Cultural differences demonstrate that there is no absolute set of things to be learned; what a man should learn is a function of his culture. But concealed behind this principle lies a corollary: in order that noticeable cultural differences shall exist at all, there must be a significant degree of conformity to norm within each society. And this prevents us from going on to assert that what a man should learn is a matter for him alone to decide. There is, in fact, no human society on the face of the earth which grants to any individual the right to learn anything he chooses. And furthermore, it is the school which is established by the community ― not, be it noted, by the family ― to ensure that the individual learns what he must know.\n* anthropologist: 인류학자 ** corollary: 논리적 귀결`,
    grammar: `People show a tendency to trust ideas that correspond to their beliefs, even though there is little or no objective evidence to support them. Such ideas may eventually turn out to be false, if the assumptions underlying them [①largely] rely on subjective observations. Careful thinkers thus try to test their existing beliefs, rather than simply maintaining them. When new evidence does not support the idea that they have entertained, they reexamine [②it] from alternative viewpoints. This inspires them to go about challenging the problematic belief. Therefore, [③think] reflectively about the existing beliefs helps people adjust them according to available evidence. Furthermore, it enables people to become less likely to accept new ideas just because they are tempting or consistent with [④what] they have long believed. Although individuals differ considerably in their belief systems, those who objectify and test their own beliefs tend to think more critically than those who [⑤do] not.`,
    vocabulary: `Some authors believe that collectives of individuals can be more intelligent than individuals taken singly, sometimes pointing to the example of ants, bees, and other social animals. It is certainly true that, by addressing a question to a collective (crowd intelligence), you may get a good answer more [①easily] than by, say, researching the literature or asking a philosopher. But this works in a [②reliable] fashion only where some genuine expert happens to be in the crowd. This is because human intelligence is an individual capability that is [③additive]. Collectives can, certainly, carry out plans that individuals cannot ― such as building Cologne Cathedral. Collectives can also evolve new social patterns over very long periods of time through trial-and-error or through the sort of transgenerational [④collaboration] that is involved, for example, in the creation and sustainment of scientific disciplines. But collectives do not write poetry or novels, discover new aspects of nature, or solve difficult mathematical problems. This is done predominantly by [⑤individuals] or by very small groups.`,
    ordering: `Museums have their origins, both materially and conceptually, in the collections of the wealthy and the privileged. Historically, they displayed the wealth of the collector, but also his cognitive power. The acquisition and display of beautiful, curious, or rare objects in the Renaissance confirmed the collector’s access to the secrets of the universe contained in those objects, which mediated between the visible and the invisible, the material world and the order that underlay it. The collection indexed its proprietor’s access to this domain of hidden meaning and placed outsiders who were granted access to the collections in an inferior position. Paying their respects to the collection, they acknowledged the status of the collector. Although the evolution of the collection into the museum during the early modern period occurs along with a series of epistemic shifts in the structure of knowledge, museums remain fundamentally concerned with expressing the relationship of knowledge and ownership to identity, power, and status.\n* epistemic: 인식론의`,
    insertion: `Trends toward a marked increase in competition have forced companies to adopt much more aggressive innovation strategies. Innovation provides one way of getting out of the competition, which is to say situations in which activities are not very profitable. Innovation indeed provides an opportunity to set oneself apart and temporarily to assume a monopoly position; this provides an opportunity to make a profit either by increasing prices or by reducing costs. There are, of course, other means that can be relied upon to survive and prosper in a market economy. These conventional means rely mainly on geographical distances and transportation costs, the limited capacity of consumers to compare prices and qualities fully, and the existence of regulated activities. All these mechanisms reduce the degree of competition and allow companies to survive even if they do not have the best product or the cheapest price. However, globalization, deregulation, and some antitrust policies are all trends which dramatically weaken the effectiveness of those conventional means. Innovative strategies, therefore, appear as the only way to survive and prosper in the new competitive environment.\n* monopoly: 독점 ** antitrust: 반(反)독점의`,
  },
};

function getSamplePassage(grade = 3, type = "default") {
  const gradePack = SAMPLES_BY_GRADE[grade] || SAMPLES_BY_GRADE[3];
  return gradePack[type] || gradePack.default;
}

function splitPassageAndFootnotes(rawText) {
  if (!rawText) return { bodyText: "", footnoteLines: [] };
  const lines = String(rawText).split(/\r?\n/);
  const bodyLines = [];
  const footnoteLines = [];
  lines.forEach((line) => {
    const trimmed = line.trim();
    if (/^\*+\s*[A-Za-z]/.test(trimmed)) {
      footnoteLines.push(trimmed);
    } else {
      bodyLines.push(line);
    }
  });
  return {
    bodyText: bodyLines.join("\n").trim(),
    footnoteLines,
  };
}

function collapseToSingleParagraph(rawText) {
  if (!rawText) return "";
  const { bodyText, footnoteLines } = splitPassageAndFootnotes(rawText);
  const singleBody = bodyText
    .replace(/-\r?\n\s*([a-z])/g, "$1")
    .replace(/\r?\n+/g, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  const normalizedFootnotes = footnoteLines
    .map((fn) => fn.replace(/\s{2,}/g, " ").trim())
    .filter(Boolean);
  return normalizedFootnotes.length > 0
    ? `${singleBody}\n${normalizedFootnotes.join(" ")}`
    : singleBody;
}

const MULTI_PASSAGE_SAMPLE = `[26년 9월 고2 21번]
A meeting in a flexible-time culture like those found in South America, parts of Europe, Africa, and the Middle East is more like an evergreen tree. An agenda with a meeting start time and a topic will probably be circulated before the meeting. This will serve as the trunk of the tree. But there’s no expectation that the meeting will progress in a linear manner. What seemed like a priority last week when the agenda was crafted is not necessarily the priority right now ― so discussion may branch off in a new direction. Other branches may sprout as some members have urgent phone calls that take them in and out of the meeting. Or sub-groups may form within the room to discuss timely subjects linked in some way to the main meeting trunk. In flexible-time cultures, it seems clear that the most productive meetings grow in unpredictable ways, and the effective manager is flexible and professional enough to capitalize on priorities and changing needs as they arise. Interruptions, agenda changes, and frequent shifts in direction are seen as natural and necessary.

[26년 9월 고2 22번]
When we are ‘always on’ we are constantly ingesting content ― reading alerts and texts, liking, checking emails, downloading, uploading, upgrading, updating, deleting, submitting responses, and posting. If we do it while we are eating, our multi-tasking is overloading us. As our will attempts to digest the virtual content its forces are diverted from the physical content, our food. It’s easy to eat a sandwich in a minute while talking on the phone. Some people are skilled at doing both at the same time. Others write a half-hearted, shorthand text while they hurriedly eat their sandwich at the same time. The result can be a misunderstood text with the need for further clarifying texts and the beginnings of nervous indigestion. Eat your sandwich. Taste it. Let it go down. Then text.
* ingest: 섭취하다

[2027 대수능 23번]
The environment in which a plant lives is inseparable from the plant itself. The environment informs what kind of plant the offspring will become; the kind that survives and thrives in a challenging scenario or doesn’t. It changes plants’ body plan and possibly directs their development. And those changes can be passed down to their offspring, whose body will develop differently from the start, and be better able to handle the harsh conditions its parents experienced. In other words, parent plants can pass on skills for surviving in a tough world. In some cases this involves whole new body parts and coats of armor. For example, wild radishes that have lived through an attack of destructive caterpillars will make baby radishes with extra-scratchy leaves, and they’ll be preloaded with defensive chemicals to better keep away threats. If these plant-children end up facing the same challenges their parents did, they’ll be much better prepared to handle them.
* offspring: 자식 ** caterpillar: 나비 나방 등의 유충`;

function parseMultiPassagesFromText(rawBulkText, startIndex = 1) {
  if (!rawBulkText || typeof rawBulkText !== "string") return [];
  const normalized = sanitizeInputText(rawBulkText, 120000).replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const lines = normalized.split("\n");
  const sections = [];
  let currentTitle = "";
  let currentLines = [];

  const flushSection = () => {
    const rawJoined = currentLines.join("\n").trim();
    if (rawJoined) {
      const collapsed = collapseToSingleParagraph(rawJoined);
      const { bodyText } = splitPassageAndFootnotes(collapsed);
      const wc = bodyText.split(/\s+/).filter(Boolean).length;
      if (wc >= 18) {
        sections.push({
          title: currentTitle || `지문 ${startIndex + sections.length}`,
          passage: collapsed,
          wordCount: wc,
        });
      }
    }
    currentTitle = "";
    currentLines = [];
  };

  let detectedExplicitDelimiter = false;
  lines.forEach((line) => {
    const trimmed = line.trim();
    if (/^(?:={3,}|-{3,})\s*$/.test(trimmed)) {
      detectedExplicitDelimiter = true;
      flushSection();
      return;
    }
    const bracketHeader = trimmed.match(
      /^(?:\[([^①②③④⑤\]]{2,45})\]|#{1,3}\s*(.{2,45})|(?:지문|Passage|문항)\s*#?\s*(\d+[^\n]{0,30}))$/i
    );
    if (bracketHeader && !/^\*+\s*[A-Za-z]/.test(trimmed)) {
      detectedExplicitDelimiter = true;
      flushSection();
      currentTitle = (bracketHeader[1] || bracketHeader[2] || `지문 ${bracketHeader[3]}`).trim();
      return;
    }
    currentLines.push(line);
  });
  flushSection();

  if (detectedExplicitDelimiter && sections.length >= 1) {
    return sections;
  }

  // 명시적 구분선이 없는 경우: 빈 줄(이중 개행) 단위로 지문을 분리하되 각주(* word: 뜻)나 짧은 번호 줄은 본문과 결합
  const rawBlocks = normalized.split(/\n\s*\n+/);
  const fallbackSections = [];
  let pendingHeader = "";

  for (let i = 0; i < rawBlocks.length; i++) {
    const blk = rawBlocks[i].trim();
    if (!blk) continue;

    // 직전 지문의 각주 블록인 경우 직전 지문에 병합
    if (/^\*+\s*[A-Za-z]/.test(blk) && fallbackSections.length > 0) {
      const prev = fallbackSections[fallbackSections.length - 1];
      prev.passage = `${prev.passage}\n${blk.replace(/\s{2,}/g, " ")}`;
      continue;
    }

    const words = blk.split(/\s+/).filter(Boolean);
    if (words.length < 10 && blk.length <= 45) {
      pendingHeader = blk.replace(/^[\[#\-\s]+|[\]\s]+$/g, "").trim();
      continue;
    }

    let bodyCandidate = blk;
    let extractedTitle = pendingHeader;
    pendingHeader = "";

    const firstLineBreak = blk.indexOf("\n");
    if (firstLineBreak !== -1 && !extractedTitle) {
      const firstLine = blk.slice(0, firstLineBreak).trim();
      const restLines = blk.slice(firstLineBreak + 1).trim();
      if (
        firstLine.length <= 42 &&
        firstLine.split(/\s+/).length <= 7 &&
        !/[.!?]$/.test(firstLine)
      ) {
        extractedTitle = firstLine.replace(/^[\[#\-\s]+|[\]\s]+$/g, "").trim();
        bodyCandidate = restLines;
      }
    }

    const collapsed = collapseToSingleParagraph(bodyCandidate);
    const { bodyText } = splitPassageAndFootnotes(collapsed);
    const wc = bodyText.split(/\s+/).filter(Boolean).length;
    if (wc >= 18) {
      fallbackSections.push({
        title: extractedTitle || `지문 ${startIndex + fallbackSections.length}`,
        passage: collapsed,
        wordCount: wc,
      });
    }
  }

  return fallbackSections;
}

function getTypeHint(type) {
  const hints = {
    blank: "💡 빈칸추론: 일반 원문을 넣으면 기출 31~34번 기준에 맞춰 핵심 개념어 또는 결론부 재진술 구간을 자동으로 [BLANK] 처리하여 출제합니다.",
    implication: "💡 함축의미: 기출 21번 기준에 맞춰 비유적·상징적 어구에 밑줄([TARGET:...])을 생성하고 문맥적 함의를 묻습니다.",
    grammar: "💡 어법: [①was] 밑줄 표기 지문 또는 일반 지문(선택 학년 기출 29번 핵심 통사 포인트 5곳 자동 설계) 모두 지원합니다.",
    vocabulary: "💡 어휘: [①word] 표기 지문 또는 일반 지문(기출 30·42번 기준 문맥 대립 어휘 자동 변형) 모두 지원합니다.",
    ordering: "💡 글의 순서: 일반 원문을 입력하면 응집 장치를 기준으로 도입부 + (A)(B)(C) 단락을 기출 36~37번 분량 비율로 자동 분할합니다.",
    insertion: "💡 문장 삽입: 일반 원문 입력 시 핵심 전환 문장을 자동 추출하고 {①}~{⑤} 위치를 구성합니다.",
    irrelevant: "💡 무관한 문장: 기출 35번의 '직전 문장 키워드 꼬리물기 함정'을 적용한 교란 문장을 자동 생성해 배치합니다.",
    summary: "💡 요약문완성: 기출 40번 기준에 맞춰 본문 아래 화살표(↓)와 함께 (A), (B) 추상화 요약문 박스가 자동 생성됩니다.",
  };
  return hints[type] || null;
}

function getRegenQuickChips(type) {
  const common = [
    "오답 선지의 매력도(교란 변별력) 강화",
    "선택지 어휘·구문을 조금 더 평이하게 조정",
    "기존과 다른 번호가 정답이 되도록 재배치",
  ];
  const byType = {
    blank: [
      "기존과 다른 문장을 빈칸 타겟으로 변경",
      "빈칸을 1단어가 아닌 핵심 구·절(6~10단어)로 출제",
      "빈칸을 핵심 추상 개념어 1단어로 출제",
    ],
    implication: [
      "기존과 다른 비유적·함축적 어구를 밑줄 타겟으로 선정",
      "표면적(문자적) 의미를 활용한 매력적 함정 선지 추가",
    ],
    grammar: [
      "관계사 vs 접속사(또는 전치사+관계대명사)를 정답 포인트로 출제",
      "길어진 주어부의 수일치 또는 동명사 주어를 정답 포인트로 출제",
      "분사(능동 -ing vs 수동 -ed) 구문을 정답 포인트로 출제",
    ],
    vocabulary: [
      "기존과 다른 문장의 핵심 어휘를 문맥 반의어로 변형",
      "단순 반의어 대신 문맥 대립 학술 어휘로 난이도 상향",
    ],
    insertion: [
      "기존과 다른 논리 전환·지시사 포함 문장을 주어진 문장으로 추출",
      "정답 위치를 후반부(③~⑤) 구간으로 설계",
    ],
    ordering: [
      "단락 (A)·(B)·(C) 분할 지점을 기존과 다르게 재구성",
      "지시사·연결어 단서가 더 명확히 드러나도록 분할",
    ],
    irrelevant: [
      "직전 문장 키워드를 이어받는 꼬리물기 함정을 더 정교하게 설계",
      "무관한 문장의 위치를 기존과 다른 번호(②~④)로 변경",
    ],
    summary: [
      "요약문 빈칸 어휘를 본문 단어 복사 없이 상위 추상어로 치환",
      "대조·인과 관계가 더 선명하게 드러나도록 요약문 재작성",
    ],
    topic: ["지엽적 예시 단어를 활용한 매력적 오답 선지 보강"],
    title: ["콜론(:) 또는 대조 구도를 활용한 상징적 영문 제목으로 구성"],
  };
  return [...(byType[type] || []), ...common];
}

function buildTeacherRegenDirective(conditionText, prevResult = null) {
  const cleanCond = sanitizeInputText(conditionText, 600).trim();
  if (!cleanCond) return "";

  let prevContext = "";
  if (prevResult && prevResult.is_suitable !== false) {
    const prevParts = [];
    if (prevResult.question) prevParts.push(`- 직전 발문: ${prevResult.question}`);
    if (prevResult.insertion_sentence) {
      prevParts.push(`- 직전 추출 문장: ${prevResult.insertion_sentence}`);
    }
    if (prevResult.answer) prevParts.push(`- 직전 정답: ${prevResult.answer}`);
    if (prevResult.answer_detail) {
      prevParts.push(`- 직전 정답 포인트: ${prevResult.answer_detail}`);
    }
    if (Array.isArray(prevResult.options) && prevResult.options.length > 0) {
      prevParts.push(`- 직전 선택지: ${prevResult.options.join(" | ")}`);
    }
    if (prevParts.length > 0) {
      prevContext = `\n[참고용 직전 생성 문항 요약 (교사의 변경 지시 대조용)]:\n${prevParts.join("\n")}`;
    }
  }

  return `<교사 재생성 특별 요구 조건 (최우선 절대 준수)>
교사가 직전 문항을 검토한 뒤 다음 조건을 반영하여 재생성할 것을 지시했습니다:
👉 "${cleanCond}"
- 위 교사의 요구 조건을 다른 일반 지침이나 기존 타겟 배정보다 최우선으로 반영하여 문항·지문 마커·선택지·해설을 새롭게 설계하십시오.
- 단, 해당 유형의 필수 마커 규격([BLANK], [TARGET:...], [①단어]~[⑤단어], {①}~{⑤}, [BLANK_A]/[BLANK_B])과 유일 정답 무결성은 반드시 유지하십시오.${prevContext}`;
}

function getPassageLabel(type) {
  const labels = {
    blank: "빈칸 추론 지문",
    implication: "함축의미 밑줄 지문",
    grammar: "어법 판단 지문",
    vocabulary: "문맥 어휘 지문",
    insertion: "문장 삽입 위치 지문",
    irrelevant: "흐름 무관 문장 지문",
    summary: "본문 지문",
  };
  return labels[type] || "출제 지문";
}

function resolveAnswerIndex(options, answer) {
  if (!Array.isArray(options) || !answer) return -1;
  const trimmedAns = String(answer).trim();
  return options.findIndex((opt, idx) => {
    const circle = String.fromCharCode(9312 + idx);
    return (
      opt === answer ||
      opt.trim() === trimmedAns ||
      circle === trimmedAns ||
      String(idx + 1) === trimmedAns
    );
  });
}

const CIRCLE_NUMS = ["①", "②", "③", "④", "⑤"];
const CIRCLE_MARKER_TYPES = new Set(["grammar", "vocabulary", "insertion", "irrelevant"]);
const ALWAYS_TWO_POINT_TYPES = new Set([
  "purpose",
  "mood",
  "atmosphere",
  "claim",
  "main_point",
  "content_match",
  "irrelevant",
]);
const CANONICAL_ORDERING_SEQS = [
  ["A", "C", "B"],
  ["B", "A", "C"],
  ["B", "C", "A"],
  ["C", "A", "B"],
  ["C", "B", "A"],
];
const CANONICAL_ORDERING_OPTIONS = CANONICAL_ORDERING_SEQS.map(
  (seq) => `(${seq[0]}) - (${seq[1]}) - (${seq[2]})`
);

function evaluateQuestionDifficulty(targetType, res, fallbackPassage = "") {
  const baseByType = {
    purpose: 18,
    mood: 20,
    atmosphere: 22,
    content_match: 20,
    claim: 25,
    main_point: 28,
    irrelevant: 34,
    topic: 38,
    title: 42,
    summary: 46,
    custom: 46,
    grammar: 50,
    ordering: 52,
    insertion: 53,
    blank: 54,
    vocabulary: 56,
    implication: 64,
  };

  let score = baseByType[targetType] ?? 45;
  const reasons = [];

  const passageSource =
    targetType === "ordering" && res?.passage_structure
      ? [
          res.passage_structure.intro,
          res.passage_structure.A,
          res.passage_structure.B,
          res.passage_structure.C,
        ]
          .filter(Boolean)
          .join(" ")
      : res?.modified_passage || fallbackPassage || "";

  const { bodyText, footnoteLines } = splitPassageAndFootnotes(passageSource);
  const cleanBody = bodyText
    .replace(/\[BLANK\]|\[TARGET:([^\]]+)\]|\[[①②③④⑤]([^\]]*)\]|\{[①②③④⑤]\}/g, " $1 $2 ")
    .trim();
  const words = cleanBody.split(/\s+/).filter(Boolean);
  const sentences = cleanBody.split(/[.!?]+/).filter((s) => s.trim().length > 3);
  const avgSentLen = words.length / Math.max(1, sentences.length);
  const complexWordRatio =
    words.filter((w) => w.replace(/[^A-Za-z]/g, "").length >= 7).length /
    Math.max(1, words.length);

  if (avgSentLen >= 21.5) {
    score += 9;
    reasons.push("장문 복합 구문");
  } else if (avgSentLen >= 18.5) {
    score += 5;
    reasons.push("중상급 문장 밀도");
  }

  if (complexWordRatio >= 0.27) {
    score += 8;
    reasons.push("고밀도 학술 어휘");
  } else if (complexWordRatio >= 0.22) {
    score += 4;
  }

  if (footnoteLines.length >= 2) {
    score += 3;
  }

  if (targetType === "blank") {
    const ansWordCount = String(res?.answer || "")
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
    if (ansWordCount >= 5) {
      score += 14;
      reasons.push("핵심 구·절 빈칸 추론(33~34번형)");
    } else if (ansWordCount >= 2) {
      score += 7;
      reasons.push("어구 빈칸 추론");
    } else {
      score -= 2;
      reasons.push("단일 개념어 빈칸(31번형)");
    }
  } else if (targetType === "implication") {
    score += 6;
    reasons.push("비유·함축 의미 추론(21번형)");
  } else if (targetType === "vocabulary") {
    score += 6;
    reasons.push("문맥 논리 대립 어휘(30번형)");
  } else if (targetType === "insertion") {
    const ins = String(res?.insertion_sentence || "").trim();
    const hasExplicitStarter =
      /^(However|For example|For instance|Therefore|Thus|Instead|In other words|Moreover|Furthermore)\b/i.test(
        ins
      );
    if (ins && !hasExplicitStarter) {
      score += 8;
      reasons.push("비명시적 논리 단절 삽입(39번형)");
    } else {
      reasons.push("응집 단서 문장 삽입");
    }
  } else if (targetType === "ordering") {
    if (words.length >= 165) {
      score += 7;
      reasons.push("고밀도 3단락 논리 배열(37번형)");
    }
  } else if (targetType === "grammar") {
    if (
      /관계부사|전치사\s*\+\s*관계|동명사\s*주어|도치|대동사|복합|삽입절/.test(
        String(res?.answer_detail || "") + " " + String(res?.explanation || "")
      )
    ) {
      score += 7;
      reasons.push("복합 통사 구조 분석");
    }
  }

  if (res?.agent_audit?.verdict === "SELF_CORRECTED") {
    score += 4;
  }

  const clampedScore = Math.max(15, Math.min(98, Math.round(score)));

  let recommendedPoints = 2;
  if (!ALWAYS_TWO_POINT_TYPES.has(targetType)) {
    if (res?.points === 3 && clampedScore >= 52) {
      recommendedPoints = 3;
    } else if (clampedScore >= 58) {
      recommendedPoints = 3;
    }
  }

  const defaultReason =
    recommendedPoints === 3
      ? "고난도 추론 및 구문·선지 변별력 요구"
      : ALWAYS_TWO_POINT_TYPES.has(targetType)
      ? "수능·학평 표준 2점 고정 유형"
      : "명시적 단서 중심의 표준 2점 난이도";

  return {
    score: clampedScore,
    recommendedPoints,
    reason:
      (typeof res?.difficulty_reason === "string" && res.difficulty_reason.trim()) ||
      (reasons.length > 0 ? reasons.join(" · ") : defaultReason),
  };
}

function getEffectivePoints(itemOrResult, fallbackType = "custom", fallbackPassage = "") {
  const res = itemOrResult?.result ? itemOrResult.result : itemOrResult;
  const type = itemOrResult?.type || fallbackType;
  const passage = itemOrResult?.passage || fallbackPassage;
  if (!res) return 2;
  if (res.points === 2 || res.points === 3) return res.points;
  return evaluateQuestionDifficulty(type, res, passage).recommendedPoints;
}

function formatStemWithPoints(questionText, points) {
  const cleanQ = String(questionText || "")
    .replace(/\s*\[[23]점\]\s*$/g, "")
    .trim();
  return points === 3 ? `${cleanQ} [3점]` : cleanQ;
}

function isItemAnswerRelocatable(item) {
  const res = item?.result;
  if (!res || res.is_suitable === false || !Array.isArray(res.options) || res.options.length !== 5) {
    return false;
  }
  const ansIdx = resolveAnswerIndex(res.options, res.answer);
  if (ansIdx === -1) return false;
  if (CIRCLE_MARKER_TYPES.has(item.type)) return false;

  if (item.type === "ordering") {
    const ps = res.passage_structure;
    const normAns = res.options[ansIdx].replace(/\s+/g, "");
    const canonicalMatch = CANONICAL_ORDERING_OPTIONS.some(
      (opt) => opt.replace(/\s+/g, "") === normAns
    );
    return Boolean(ps && ps.A && ps.B && ps.C && canonicalMatch);
  }

  const hasBareCircles = res.options.every((o) => CIRCLE_NUMS.includes(String(o).trim()));
  return !hasBareCircles;
}

function swapAbcTokens(text, labelMap) {
  if (typeof text !== "string" || !text) return text;
  return text.replace(/\(([ABC])\)/g, (_, ch) => `(${labelMap[ch] || ch})`);
}

function relocateItemAnswer(item, targetIdx) {
  if (!item?.result || targetIdx < 0 || targetIdx > 4) return item;
  const res = item.result;
  const oldAnsIdx = resolveAnswerIndex(res.options, res.answer);
  if (oldAnsIdx === -1 || oldAnsIdx === targetIdx) return item;

  if (item.type === "ordering" && res.passage_structure) {
    const normOldOpt = res.options[oldAnsIdx].replace(/\s+/g, "");
    const canonicalOldIdx = CANONICAL_ORDERING_OPTIONS.findIndex(
      (o) => o.replace(/\s+/g, "") === normOldOpt
    );
    if (canonicalOldIdx === -1) return item;

    const oldSeq = CANONICAL_ORDERING_SEQS[canonicalOldIdx];
    const newSeq = CANONICAL_ORDERING_SEQS[targetIdx];
    const labelMap = {
      [oldSeq[0]]: newSeq[0],
      [oldSeq[1]]: newSeq[1],
      [oldSeq[2]]: newSeq[2],
    };
    const invMap = {
      [newSeq[0]]: oldSeq[0],
      [newSeq[1]]: oldSeq[1],
      [newSeq[2]]: oldSeq[2],
    };

    const ps = res.passage_structure;
    const newPassageStructure = {
      ...ps,
      A: ps[invMap.A],
      B: ps[invMap.B],
      C: ps[invMap.C],
    };

    let newDistractorLogic = res.distractor_logic ? { ...res.distractor_logic } : null;
    if (res.distractor_logic) {
      const rebuilt = {};
      CANONICAL_ORDERING_SEQS.forEach((seq, idx) => {
        const origTripleStr = `(${invMap[seq[0]]})-(${invMap[seq[1]]})-(${invMap[seq[2]]})`;
        const prevOptIdx = res.options.findIndex(
          (o) => o.replace(/\s+/g, "") === origTripleStr
        );
        if (prevOptIdx !== -1 && res.distractor_logic[String(prevOptIdx + 1)]) {
          rebuilt[String(idx + 1)] = swapAbcTokens(
            res.distractor_logic[String(prevOptIdx + 1)],
            labelMap
          );
        } else {
          rebuilt[String(idx + 1)] = `[오답] (${seq.join(
            ") - ("
          )}) 배열은 단락 간 지시사 및 응집 연결 순서와 일치하지 않습니다.`;
        }
      });
      newDistractorLogic = rebuilt;
    }

    return {
      ...item,
      result: {
        ...res,
        passage_structure: newPassageStructure,
        options: [...CANONICAL_ORDERING_OPTIONS],
        answer: CANONICAL_ORDERING_OPTIONS[targetIdx],
        answer_detail: swapAbcTokens(res.answer_detail, labelMap),
        explanation: swapAbcTokens(res.explanation, labelMap),
        distractor_logic: newDistractorLogic,
      },
    };
  }

  // 일반 5지선다 텍스트 선택지 문항: 정답 선지와 목표 번호 선지를 안전하게 교차 재배열
  const perm = [0, 1, 2, 3, 4];
  perm[oldAnsIdx] = targetIdx;
  perm[targetIdx] = oldAnsIdx;

  const newOptions = perm.map((oldIdx) => res.options[oldIdx]);
  const newAnswer = newOptions[targetIdx];

  let newDistractorLogic = res.distractor_logic ? { ...res.distractor_logic } : null;
  if (res.distractor_logic) {
    const remapped = {};
    perm.forEach((oldIdx, newIdx) => {
      const rawEntry = res.distractor_logic[String(oldIdx + 1)];
      if (rawEntry) {
        remapped[String(newIdx + 1)] = rawEntry.replace(/^\s*[①②③④⑤]\s*/, "");
      }
    });
    newDistractorLogic = remapped;
  }

  const oldCircle = CIRCLE_NUMS[oldAnsIdx];
  const newCircle = CIRCLE_NUMS[targetIdx];
  let newExplanation = res.explanation;
  if (typeof newExplanation === "string") {
    newExplanation = newExplanation.replace(
      new RegExp(`(정답은|답은|선택지는)\\s*${oldCircle}`, "g"),
      `$1 ${newCircle}`
    );
  }

  return {
    ...item,
    result: {
      ...res,
      options: newOptions,
      answer: newAnswer,
      explanation: newExplanation,
      distractor_logic: newDistractorLogic,
    },
  };
}

function buildDifficultyCalibratedCartPoints(cartItems) {
  if (!Array.isArray(cartItems) || cartItems.length === 0) {
    return { updatedMap: {}, threePointCount: 0, totalPoints: 0 };
  }

  const evaluated = cartItems.map((item) => {
    const diff = evaluateQuestionDifficulty(item.type, item.result, item.passage);
    const eligibleForThree = !ALWAYS_TWO_POINT_TYPES.has(item.type) && diff.score >= 53;
    return { item, diff, eligibleForThree };
  });

  // 실제 수능 독해(28문항 중 약 9~10문항 = 약 35~40%) 비율과 절대 난이도(>=58)를 함께 고려
  const maxThreeCap =
    cartItems.length >= 5
      ? Math.max(1, Math.round(cartItems.length * 0.4))
      : cartItems.length;

  const rankedEligible = evaluated
    .filter((e) => e.eligibleForThree)
    .sort((a, b) => b.diff.score - a.diff.score);

  const selectedThreeIds = new Set();
  rankedEligible.forEach((entry, idx) => {
    if (idx < maxThreeCap && (entry.diff.score >= 56 || idx < Math.floor(cartItems.length * 0.3))) {
      selectedThreeIds.add(entry.item.id);
    }
  });

  const updatedMap = {};
  let threePointCount = 0;
  let totalPoints = 0;

  evaluated.forEach(({ item, diff }) => {
    const nextPoints = selectedThreeIds.has(item.id) ? 3 : 2;
    if (nextPoints === 3) threePointCount += 1;
    totalPoints += nextPoints;

    if (
      item.result?.points !== nextPoints ||
      item.result?.difficulty_score !== diff.score ||
      !item.result?.difficulty_reason
    ) {
      updatedMap[item.id] = {
        ...item,
        result: {
          ...item.result,
          points: nextPoints,
          difficulty_score: diff.score,
          difficulty_reason: diff.reason,
        },
      };
    }
  });

  return { updatedMap, threePointCount, totalPoints };
}

function cleanPassageForTargetType(rawPassage, targetType) {
  if (!rawPassage) return "";
  const { bodyText, footnoteLines } = splitPassageAndFootnotes(rawPassage);
  let cleaned = bodyText
    .replace(/-\r?\n\s*([a-z])/g, "$1")
    .replace(/\r?\n+/g, " ");

  // 다른 유형 샘플에 남아 있던 밑줄/위치 마커가 현재 출제 유형에 오염되지 않도록 사전 정화
  if (targetType !== "grammar" && targetType !== "vocabulary") {
    cleaned = cleaned.replace(/\[[①②③④⑤]([^\]]+)\]/g, "$1");
  }
  if (targetType !== "insertion" && targetType !== "irrelevant") {
    cleaned = cleaned
      .replace(/\{\s*[①②③④⑤]\s*\}|\(\s*[①②③④⑤]\s*\)/g, " ")
      .replace(/\[(?:삽입할?\s*문장|주어진\s*문장)\]\s*/gi, "");
  }
  cleaned = cleaned.replace(/[ \t]{2,}/g, " ").trim();
  return footnoteLines.length > 0 ? `${cleaned}\n${footnoteLines.join(" ")}` : cleaned;
}

function cleanInsertionSentence(sent) {
  if (!sent || typeof sent !== "string") return "";
  return sent
    .replace(/^\s*(?:\[?(?:주어진\s*문장|삽입할?\s*문장|Given\s*Sentence)\]?\s*:?\s*)+/i, "")
    .replace(
      /^\s*(?:[①②③④⑤]|\(\s*[①②③④⑤1-5A-Ca-c]\s*\)|\[\s*[①②③④⑤1-5]\s*\]|\{\s*[①②③④⑤1-5]\s*\}|[1-5][.)])\s*/,
      ""
    )
    .replace(/\{\s*[①②③④⑤]\s*\}|\(\s*[①②③④⑤]\s*\)|\[\s*[①②③④⑤]\s*\]/g, " ")
    .replace(/\[[①②③④⑤]([^\]]+)\]/g, "$1")
    .replace(/[①②③④⑤]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function stripLeadingChoicePrefix(str) {
  if (typeof str !== "string") return "";
  return str
    .trim()
    .replace(/^(?:[①②③④⑤]|\(\s*[1-5]\s*\)|\[\s*[1-5]\s*\]|[1-5][.)])\s*/, "")
    .trim();
}

function extractCircleAnswer(rawAns, options = []) {
  if (!rawAns) return "";
  const s = String(rawAns).trim();
  for (let i = 0; i < 5; i++) {
    if (s.includes(CIRCLE_NUMS[i])) return CIRCLE_NUMS[i];
  }
  const numMatch = s.match(/^[(\[]?([1-5])[)\].번]?$/);
  if (numMatch) return CIRCLE_NUMS[Number(numMatch[1]) - 1];
  const letterMatch = s.match(/^\(?([a-e])\)?$/i);
  if (letterMatch) {
    const idx = "abcde".indexOf(letterMatch[1].toLowerCase());
    if (idx !== -1) return CIRCLE_NUMS[idx];
  }
  const resolved = resolveAnswerIndex(options, s);
  return resolved !== -1 ? CIRCLE_NUMS[resolved] : s;
}

function normalizeQuestionResult(rawParsed, targetType) {
  if (!rawParsed || typeof rawParsed !== "object" || rawParsed.is_suitable === false) {
    return rawParsed;
  }

  const next = { ...rawParsed };

  // 발문 앞 불필요한 문항 번호("38. " 등) 및 발문 끝에 중복 부착된 "[3점]"/"[2점]" 추출·정화
  if (typeof next.question === "string") {
    const ptMatch = next.question.match(/\[([23])점\]\s*$/);
    if (ptMatch && next.points !== 2 && next.points !== 3) {
      next.points = Number(ptMatch[1]);
    }
    next.question = next.question
      .trim()
      .replace(/^\d{1,2}\.\s*/, "")
      .replace(/\s*\[[23]점\]\s*$/g, "")
      .trim();
  }

  // 타 유형 스키마 잔여 필드 강제 초기화 (유형 간 오염 방지)
  if (targetType !== "insertion") next.insertion_sentence = null;
  if (targetType !== "summary") next.summary_sentence = null;
  if (targetType !== "ordering") next.passage_structure = null;

  if (targetType === "insertion" && next.insertion_sentence) {
    next.insertion_sentence = cleanInsertionSentence(next.insertion_sentence);
  }

  if (targetType === "ordering" && next.passage_structure && typeof next.passage_structure === "object") {
    const cleanedStruct = { ...next.passage_structure };
    ["intro", "A", "B", "C"].forEach((k) => {
      if (typeof cleanedStruct[k] === "string") {
        cleanedStruct[k] = cleanedStruct[k]
          .replace(/\r?\n+/g, " ")
          .replace(/[ \t]{2,}/g, " ")
          .trim();
      }
    });
    next.passage_structure = cleanedStruct;
  }

  if (typeof next.summary_sentence === "string") {
    next.summary_sentence = next.summary_sentence
      .replace(/\r?\n+/g, " ")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  }

  // 지문 내 마커 정규화, 단일 문단 병합 및 누락 마커 복구
  if (typeof next.modified_passage === "string" && next.modified_passage.trim()) {
    const { bodyText, footnoteLines } = splitPassageAndFootnotes(next.modified_passage);
    let mp = bodyText.replace(/\r?\n+/g, " ").replace(/[ \t]{2,}/g, " ").trim();

    if (targetType === "insertion" || targetType === "irrelevant") {
      // 이전 어법/어휘 밑줄 마커 해제
      mp = mp.replace(/\[([①②③④⑤])([A-Za-z][^\]]*)\]/g, "$2");

      // 문장 삽입에서 추출된 주어진 문장이 본문에 중복 잔류한 경우 제거
      if (
        targetType === "insertion" &&
        next.insertion_sentence &&
        next.insertion_sentence.length > 24 &&
        mp.includes(next.insertion_sentence)
      ) {
        mp = mp.replace(next.insertion_sentence, " ");
      }

      // ( ① ), [ ① ], { ① }, ① 등을 단일 {①} 마커로 통합하고 중복 제거
      CIRCLE_NUMS.forEach((c) => {
        const anyMarkerRe = new RegExp(
          `(?:\\(\\s*${c}\\s*\\)|\\[\\s*${c}\\s*\\]|\\{\\s*${c}\\s*\\}|${c})`,
          "g"
        );
        mp = mp.replace(anyMarkerRe, `{${c}}`);
        const dupMarkerRe = new RegExp(`\\{${c}\\}(?:\\s*\\{${c}\\})+`, "g");
        mp = mp.replace(dupMarkerRe, `{${c}}`);
      });
      mp = mp.replace(/[ \t]{2,}/g, " ").trim();
    } else if (targetType === "grammar" || targetType === "vocabulary") {
      mp = mp.replace(/\{\s*([①②③④⑤])\s*\}/g, "$1");
      const letters = ["a", "b", "c", "d", "e"];

      CIRCLE_NUMS.forEach((c, idx) => {
        const ltr = letters[idx];
        // 중복 번호 "[① ①word]" 또는 "① [①word]" 정리
        mp = mp.replace(new RegExp(`(?:\\(\\s*${c}\\s*\\)|${c})\\s*\\[${c}`, "g"), `[${c}`);
        mp = mp.replace(new RegExp(`\\[${c}\\s*${c}\\s*`, "g"), `[${c}`);
        mp = mp.replace(new RegExp(`\\[${c}\\s+([^\\]]+)\\]`, "g"), `[${c}$1]`);
        // "① [word]" -> "[①word]"
        mp = mp.replace(
          new RegExp(`(?:\\(\\s*${c}\\s*\\)|${c})\\s*\\[([^①②③④⑤\\]]+)\\]`, "g"),
          `[${c}$1]`
        );

        // [①단어] 마커가 누락되었으나 "(a) word" 또는 "① word" 형태로 존재하는 경우 자동 복구
        if (!new RegExp(`\\[${c}[^\\]]+\\]`).test(mp)) {
          mp = mp.replace(
            new RegExp(`\\[\\s*\\(${ltr}\\)\\s*([A-Za-z][A-Za-z'\\-]*)\\s*\\]`, "i"),
            `[${c}$1]`
          );
        }
        if (!new RegExp(`\\[${c}[^\\]]+\\]`).test(mp)) {
          mp = mp.replace(
            new RegExp(`\\(${ltr}\\)\\s*\\[?([A-Za-z][A-Za-z'\\-]*)\\]?`, "i"),
            `[${c}$1]`
          );
        }
        if (!new RegExp(`\\[${c}[^\\]]+\\]`).test(mp)) {
          mp = mp.replace(
            new RegExp(`(?:\\(\\s*${c}\\s*\\)|${c})\\s*([A-Za-z][A-Za-z'\\-]*)`),
            `[${c}$1]`
          );
        }
      });
    } else {
      // 일반 독해/빈칸/함축/요약 유형에 불필요하게 섞인 위치 마커 제거
      mp = mp
        .replace(/\{\s*[①②③④⑤]\s*\}/g, "")
        .replace(/\[[①②③④⑤]([^\]]+)\]/g, "$1")
        .replace(/[ \t]{2,}/g, " ")
        .trim();
    }

    mp = mp.replace(/\r?\n+/g, " ").replace(/[ \t]{2,}/g, " ").trim();
    next.modified_passage =
      footnoteLines.length > 0 ? `${mp}\n${footnoteLines.join(" ")}` : mp;
  }

  // 선택지 및 정답 정규화
  if (CIRCLE_MARKER_TYPES.has(targetType)) {
    const prevOptions = Array.isArray(next.options) ? next.options : [];
    next.answer = extractCircleAnswer(next.answer, prevOptions);
    next.options = [...CIRCLE_NUMS];
  } else if (Array.isArray(next.options)) {
    const prevAnsIdx = resolveAnswerIndex(next.options, next.answer);
    const strippedOpts = next.options.map((o) => stripLeadingChoicePrefix(String(o ?? "")));
    const cleanedOpts = strippedOpts.filter((o) => o.length > 0);
    next.options = cleanedOpts;

    // 빈 선택지를 거르면 번호가 밀리므로, 정답은 거르기 전 번호로 찾는다.
    if (prevAnsIdx !== -1) {
      next.answer = strippedOpts[prevAnsIdx];
    } else if (typeof next.answer === "string") {
      const strippedAns = stripLeadingChoicePrefix(next.answer);
      const matchedIdx = resolveAnswerIndex(cleanedOpts, strippedAns);
      next.answer = matchedIdx !== -1 ? cleanedOpts[matchedIdx] : strippedAns;
    }
  }

  // 난이도 기반 배점(2점 / 3점) 산출 및 보정 (실용문·심경·일치·무관 등 2점 고정 유형 가드레일 포함)
  const diffEval = evaluateQuestionDifficulty(targetType, next);
  next.difficulty_score = diffEval.score;
  next.difficulty_reason = diffEval.reason;
  if (ALWAYS_TWO_POINT_TYPES.has(targetType)) {
    next.points = 2;
  } else if (next.points === 2 || next.points === 3) {
    next.points = next.points === 3 && diffEval.score < 48 ? 2 : next.points;
  } else {
    next.points = diffEval.recommendedPoints;
  }

  return next;
}

function validateQuestionStructure(res, targetType) {
  if (!res || res.is_suitable === false) return [];
  const issues = [];

  if (!Array.isArray(res.options) || res.options.length !== 5) {
    issues.push(
      `선택지(보기)가 5개여야 하나 현재 ${Array.isArray(res.options) ? res.options.length : 0}개입니다.`
    );
  } else {
    const emptyIdx = res.options.findIndex((o) => !String(o || "").trim());
    if (emptyIdx !== -1) {
      issues.push(`${emptyIdx + 1}번 선택지 내용이 비어 있습니다.`);
    }
    const uniqueCount = new Set(res.options.map((o) => String(o).trim().toLowerCase())).size;
    if (uniqueCount < 5) {
      issues.push("중복된 선택지(보기)가 존재합니다.");
    }
  }

  if (resolveAnswerIndex(res.options, res.answer) === -1) {
    issues.push("정답이 ①~⑤ 선택지와 정확히 매칭되지 않습니다.");
  }

  const mp = String(res.modified_passage || "");

  if (targetType === "grammar" || targetType === "vocabulary") {
    const missing = CIRCLE_NUMS.filter((c) => !new RegExp(`\\[${c}[^\\]]+\\]`).test(mp));
    if (missing.length > 0) {
      issues.push(`지문 내 밑줄 보기 마커(${missing.join(", ")})가 누락되었습니다.`);
    }
  } else if (targetType === "insertion") {
    if (!res.insertion_sentence || res.insertion_sentence.trim().split(/\s+/).length < 4) {
      issues.push("문장 삽입용 [주어진 문장]이 누락되었거나 너무 짧습니다.");
    }
    const missing = CIRCLE_NUMS.filter((c) => !mp.includes(`{${c}}`));
    if (missing.length > 0) {
      issues.push(`지문 내 삽입 위치 마커(${missing.join(", ")})가 누락되었습니다.`);
    }
  } else if (targetType === "irrelevant") {
    const missing = CIRCLE_NUMS.filter((c) => !mp.includes(`{${c}}`));
    if (missing.length > 0) {
      issues.push(`지문 내 문장 번호 마커(${missing.join(", ")})가 누락되었습니다.`);
    }
  } else if (targetType === "blank") {
    if (!mp.includes("[BLANK]")) {
      issues.push("지문 내 빈칸([BLANK]) 표시가 누락되었습니다.");
    }
  } else if (targetType === "implication") {
    if (!/\[TARGET:[^\]]+\]/.test(mp)) {
      issues.push("지문 내 함축의미 밑줄([TARGET:...]) 표시가 누락되었습니다.");
    }
  } else if (targetType === "ordering") {
    const ps = res.passage_structure;
    if (!ps || !ps.intro || !ps.A || !ps.B || !ps.C) {
      issues.push("글의 순서 단락(주어진 글, A, B, C) 중 일부가 누락되었습니다.");
    }
  } else if (targetType === "summary") {
    const ss = String(res.summary_sentence || "");
    if (!ss.includes("[BLANK_A]") || !ss.includes("[BLANK_B]")) {
      issues.push("요약문 내 (A) 또는 (B) 빈칸 마커가 누락되었습니다.");
    }
  }

  return issues;
}

function formatItemToText(item, qNumber = null, includeSolution = true) {
  if (!item || !item.result) return "";
  const { result, type, typeLabel, passage } = item;
  const points = getEffectivePoints(item);
  const numPrefix = qNumber !== null ? `${qNumber}. ` : "";
  let out = "";

  if (qNumber === null) {
    out += `[수능·학평 표준 영어 문항 - ${typeLabel || type} (${points}점)]\n\n`;
  }
  out += `${numPrefix}${formatStemWithPoints(result.question || "", points)}`;
  if (qNumber !== null && typeLabel) {
    out += ` [${typeLabel.split(" ")[0]}]`;
  }
  out += `\n\n`;

  if (result.insertion_sentence) {
    out += `[주어진 문장]\n${result.insertion_sentence}\n\n`;
  }

  if (type === "ordering" && result.passage_structure) {
    if (result.passage_structure.intro) out += `${result.passage_structure.intro}\n\n`;
    ["A", "B", "C"].forEach((k) => {
      if (result.passage_structure[k]) out += `(${k}) ${result.passage_structure[k]}\n\n`;
    });
  } else {
    const singleParaPassage = collapseToSingleParagraph(result.modified_passage || passage || "");
    const cleanPassage = singleParaPassage
      .replace(/\[BLANK\]/g, "____________________")
      .replace(/\[TARGET:([^\]]+)\]/g, "_$1_");
    out += `${cleanPassage}\n\n`;
  }

  if (result.summary_sentence) {
    const cleanSummary = result.summary_sentence
      .replace(/\[BLANK_A\]/g, "(A) ________")
      .replace(/\[BLANK_B\]/g, "(B) ________");
    out += `↓\n[요약문] ${cleanSummary}\n\n`;
  }

  if (result.options) {
    const nums = ["①", "②", "③", "④", "⑤"];
    const isAllBare =
      result.options.length === 5 &&
      result.options.every((opt) => nums.includes(String(opt).trim()));
    if (isAllBare) {
      out += `${nums.join("   ")}\n\n`;
    } else {
      result.options.forEach((opt, idx) => {
        const trimmed = opt.trim();
        out += nums.includes(trimmed) ? `${trimmed}\n` : `${nums[idx]} ${opt}\n`;
      });
      out += `\n`;
    }
  }

  if (includeSolution) {
    out += `----------------------------------------\n`;
    out += `[정답] ${result.answer || ""}\n`;
    if (result.answer_detail) out += `[핵심 포인트] ${result.answer_detail}\n`;
    if (result.explanation) out += `[해설]\n${result.explanation}\n`;
    if (result.distractor_logic) {
      out += `[선택지별 정오답 분석]\n`;
      const nums = ["①", "②", "③", "④", "⑤"];
      ["1", "2", "3", "4", "5"].forEach((k, idx) => {
        if (result.distractor_logic[k]) out += `  ${nums[idx]} ${result.distractor_logic[k]}\n`;
      });
    }
    out += `\n`;
  }
  return out;
}

// @split-body-end
export { SAMPLES_BY_GRADE, getSamplePassage, splitPassageAndFootnotes, collapseToSingleParagraph, MULTI_PASSAGE_SAMPLE, parseMultiPassagesFromText, getTypeHint, getRegenQuickChips, buildTeacherRegenDirective, getPassageLabel, resolveAnswerIndex, CIRCLE_NUMS, CIRCLE_MARKER_TYPES, ALWAYS_TWO_POINT_TYPES, CANONICAL_ORDERING_SEQS, CANONICAL_ORDERING_OPTIONS, evaluateQuestionDifficulty, getEffectivePoints, formatStemWithPoints, isItemAnswerRelocatable, swapAbcTokens, relocateItemAnswer, buildDifficultyCalibratedCartPoints, cleanPassageForTargetType, cleanInsertionSentence, stripLeadingChoicePrefix, extractCircleAnswer, normalizeQuestionResult, validateQuestionStructure, formatItemToText }; // @split-export
