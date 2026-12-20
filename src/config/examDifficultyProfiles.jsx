import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   D1. 모의고사 난이도 프로파일 (학년별 · 시기별 실측)
   - mar: 2026학년도 3월 고1·고2·고3 전국연합학력평가 영어 영역 문제지를 직접 측정한 값
     (독해 18~45번 지문, 학년당 약 24개 지문. 도표·안내문은 제외하고 core 집계)
   - sep: 9월 문제지 PDF가 입력되면 같은 방식으로 채움 (null이면 UI에서 비활성)
   - 지표: words(단어 수), avg_sent(문장당 단어), avg_wlen(평균 단어 길이),
           long9(9자 이상 단어 %), fk(Flesch-Kincaid 학년 지수), foot(하단 각주 수)
   - core는 20~24·26·29~40번 지문의 25/50/75 백분위·최소·최대 (쉬움=p25, 표준=med, 어려움=p75)
   - groups는 유형별 평균 (n이 2 이상인 유형만 분량 보정에 사용)
   ═══════════════════════════════════════════════════════════════════════════ */
const EXAM_DIFFICULTY_PROFILES = {
  mar: {
    label: "3월 모의고사 (2026 전국연합 실측)",
    source: "2026학년도 3월 고1·고2·고3 전국연합학력평가 영어 영역 문제지",
    grades: {
  "1": {
    "core": {
      "words": {
        "p25": 136.0,
        "med": 138.5,
        "p75": 154.2,
        "min": 108,
        "max": 162
      },
      "avg_sent": {
        "p25": 19.5,
        "med": 20.6,
        "p75": 22.6,
        "min": 15.7,
        "max": 32.4
      },
      "avg_wlen": {
        "p25": 4.6,
        "med": 4.8,
        "p75": 5.0,
        "min": 4.19,
        "max": 6.56
      },
      "long9": {
        "p25": 7.9,
        "med": 10.0,
        "p75": 11.8,
        "min": 3.2,
        "max": 27.8
      },
      "fk": {
        "p25": 10.0,
        "med": 11.2,
        "p75": 12.6,
        "min": 7.4,
        "max": 18.4
      }
    },
    "foot": {
      "mean": 1.9,
      "max": 3,
      "zero_ratio": 0.0
    },
    "groups": {
      "general": {
        "words": 148,
        "avg_sent": 23.7,
        "avg_wlen": 4.6,
        "long9": 8.4,
        "fk": 11.3,
        "n": 7
      },
      "grammar": {
        "words": 161,
        "avg_sent": 20.1,
        "avg_wlen": 4.7,
        "long9": 9.9,
        "fk": 11.2,
        "n": 1
      },
      "vocab": {
        "words": 126,
        "avg_sent": 21.0,
        "avg_wlen": 5.3,
        "long9": 14.3,
        "fk": 13.4,
        "n": 1
      },
      "blank": {
        "words": 137.8,
        "avg_sent": 19.5,
        "avg_wlen": 5.0,
        "long9": 12.6,
        "fk": 11.6,
        "n": 4
      },
      "order": {
        "words": 140,
        "avg_sent": 20.4,
        "avg_wlen": 5.0,
        "long9": 11.4,
        "fk": 11.6,
        "n": 2
      },
      "insert": {
        "words": 137,
        "avg_sent": 19.5,
        "avg_wlen": 4.8,
        "long9": 8.3,
        "fk": 10.9,
        "n": 2
      },
      "summary": {
        "words": 136,
        "avg_sent": 22.7,
        "avg_wlen": 5.2,
        "long9": 13.2,
        "fk": 12.9,
        "n": 1
      },
      "long_a": {
        "words": 213,
        "avg_sent": 23.7,
        "avg_wlen": 4.7,
        "long9": 8.0,
        "fk": 11.7,
        "n": 1
      },
      "long_b": {
        "words": 303,
        "avg_sent": 16.8,
        "avg_wlen": 4.1,
        "long9": 3.3,
        "fk": 6.6,
        "n": 1
      },
      "practical": {
        "words": 101.8,
        "avg_sent": 13.8,
        "avg_wlen": 4.4,
        "long9": 4.8,
        "fk": 7.1,
        "n": 4
      }
    }
  },
  "2": {
    "core": {
      "words": {
        "p25": 154.2,
        "med": 164.0,
        "p75": 168.8,
        "min": 116,
        "max": 182
      },
      "avg_sent": {
        "p25": 20.1,
        "med": 21.1,
        "p75": 24.4,
        "min": 16.9,
        "max": 33.6
      },
      "avg_wlen": {
        "p25": 4.8,
        "med": 5.0,
        "p75": 5.2,
        "min": 4.48,
        "max": 5.88
      },
      "long9": {
        "p25": 9.2,
        "med": 15.2,
        "p75": 17.2,
        "min": 7.9,
        "max": 25.5
      },
      "fk": {
        "p25": 11.3,
        "med": 12.8,
        "p75": 14.3,
        "min": 9.0,
        "max": 18.1
      }
    },
    "foot": {
      "mean": 1.2,
      "max": 3,
      "zero_ratio": 0.24
    },
    "groups": {
      "general": {
        "words": 154.3,
        "avg_sent": 20.8,
        "avg_wlen": 4.9,
        "long9": 12.0,
        "fk": 11.5,
        "n": 7
      },
      "grammar": {
        "words": 169,
        "avg_sent": 21.1,
        "avg_wlen": 4.8,
        "long9": 10.1,
        "fk": 11.5,
        "n": 1
      },
      "vocab": {
        "words": 164,
        "avg_sent": 23.4,
        "avg_wlen": 5.9,
        "long9": 22.0,
        "fk": 16.5,
        "n": 1
      },
      "blank": {
        "words": 167.8,
        "avg_sent": 26.6,
        "avg_wlen": 5.1,
        "long9": 14.0,
        "fk": 15.0,
        "n": 4
      },
      "order": {
        "words": 154,
        "avg_sent": 20.5,
        "avg_wlen": 5.2,
        "long9": 16.3,
        "fk": 13.3,
        "n": 2
      },
      "insert": {
        "words": 164,
        "avg_sent": 21.9,
        "avg_wlen": 5.1,
        "long9": 16.5,
        "fk": 12.8,
        "n": 2
      },
      "summary": {
        "words": 182,
        "avg_sent": 20.2,
        "avg_wlen": 5.6,
        "long9": 21.4,
        "fk": 14.5,
        "n": 1
      },
      "long_a": {
        "words": 239,
        "avg_sent": 21.7,
        "avg_wlen": 5.4,
        "long9": 14.6,
        "fk": 14.2,
        "n": 1
      },
      "long_b": {
        "words": 339,
        "avg_sent": 12.1,
        "avg_wlen": 4.5,
        "long9": 3.5,
        "fk": 6.5,
        "n": 1
      },
      "practical": {
        "words": 99.2,
        "avg_sent": 11.5,
        "avg_wlen": 4.7,
        "long9": 9.8,
        "fk": 7.0,
        "n": 4
      }
    }
  },
  "3": {
    "core": {
      "words": {
        "p25": 154.5,
        "med": 178.0,
        "p75": 190.2,
        "min": 144,
        "max": 204
      },
      "avg_sent": {
        "p25": 19.9,
        "med": 22.1,
        "p75": 25.4,
        "min": 16.0,
        "max": 37.0
      },
      "avg_wlen": {
        "p25": 4.7,
        "med": 5.0,
        "p75": 5.3,
        "min": 4.19,
        "max": 5.58
      },
      "long9": {
        "p25": 11.0,
        "med": 14.7,
        "p75": 17.3,
        "min": 4.0,
        "max": 23.5
      },
      "fk": {
        "p25": 10.9,
        "med": 14.1,
        "p75": 14.5,
        "min": 9.3,
        "max": 19.1
      }
    },
    "foot": {
      "mean": 1.4,
      "max": 3,
      "zero_ratio": 0.24
    },
    "groups": {
      "general": {
        "words": 166.9,
        "avg_sent": 22.8,
        "avg_wlen": 4.8,
        "long9": 12.3,
        "fk": 12.3,
        "n": 7
      },
      "grammar": {
        "words": 179,
        "avg_sent": 22.4,
        "avg_wlen": 5.5,
        "long9": 23.5,
        "fk": 14.5,
        "n": 1
      },
      "vocab": {
        "words": 183,
        "avg_sent": 16.6,
        "avg_wlen": 4.8,
        "long9": 11.5,
        "fk": 9.8,
        "n": 1
      },
      "blank": {
        "words": 162.8,
        "avg_sent": 21.0,
        "avg_wlen": 5.2,
        "long9": 15.5,
        "fk": 13.6,
        "n": 4
      },
      "order": {
        "words": 188.5,
        "avg_sent": 23.9,
        "avg_wlen": 4.6,
        "long9": 9.3,
        "fk": 12.5,
        "n": 2
      },
      "insert": {
        "words": 194.5,
        "avg_sent": 31.2,
        "avg_wlen": 5.1,
        "long9": 15.8,
        "fk": 16.5,
        "n": 2
      },
      "summary": {
        "words": 193,
        "avg_sent": 27.6,
        "avg_wlen": 5.6,
        "long9": 18.7,
        "fk": 17.1,
        "n": 1
      },
      "long_a": {
        "words": 256,
        "avg_sent": 21.3,
        "avg_wlen": 4.5,
        "long9": 7.4,
        "fk": 9.8,
        "n": 1
      },
      "long_b": {
        "words": 362,
        "avg_sent": 16.5,
        "avg_wlen": 4.5,
        "long9": 4.1,
        "fk": 8.1,
        "n": 1
      },
      "practical": {
        "words": 95.2,
        "avg_sent": 12.1,
        "avg_wlen": 4.7,
        "long9": 8.7,
        "fk": 7.5,
        "n": 4
      }
    }
  }
},
  },
  sep: null,
};

// @split-body-end
export { EXAM_DIFFICULTY_PROFILES }; // @split-export
