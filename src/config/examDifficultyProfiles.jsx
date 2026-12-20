import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
// @split-body-start
/* ═══════════════════════════════════════════════════════════════════════════
   D1. 모의고사 난이도 프로파일 (학년별 · 시기별 실측)
   - mar: 2026학년도 3월 고1·고2·고3 전국연합학력평가 영어 영역 문제지를 직접 측정한 값
     (독해 18~45번 지문, 학년당 약 24개 지문. 도표·안내문은 제외하고 core 집계)
   - jun: 2026학년도 6월 고1·고2 전국연합학력평가 + 2027학년도 수능 6월 모의평가(고3) 문제지 측정값
   - sep: 2026학년도 9월 고1·고2 전국연합학력평가 + 2027학년도 수능 9월 모의평가(고3) 문제지 측정값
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
  jun: {
    label: "6월 모의고사 (고1·고2 전국연합 / 고3 평가원 모의평가 실측)",
    source: "2026학년도 6월 고1·고2 전국연합학력평가, 2027학년도 대학수학능력시험 6월 모의평가 영어 영역 문제지",
    grades: {
    "1": {
      "core": {
        "words": {
          "p25": 136.0,
          "med": 148.0,
          "p75": 158.8,
          "min": 115,
          "max": 189
        },
        "avg_sent": {
          "p25": 18.1,
          "med": 20.3,
          "p75": 26.4,
          "min": 15.1,
          "max": 32.2
        },
        "avg_wlen": {
          "p25": 4.5,
          "med": 4.7,
          "p75": 4.9,
          "min": 4.11,
          "max": 5.92
        },
        "long9": {
          "p25": 7.5,
          "med": 9.1,
          "p75": 12.5,
          "min": 4.8,
          "max": 20.6
        },
        "fk": {
          "p25": 9.1,
          "med": 11.6,
          "p75": 13.4,
          "min": 7.8,
          "max": 16.6
        }
      },
      "foot": {
        "mean": 1.4,
        "max": 3,
        "zero_ratio": 0.28
      },
      "groups": {
        "general": {
          "words": 135.1,
          "avg_sent": 19.9,
          "avg_wlen": 5.0,
          "long9": 11.7,
          "fk": 11.3,
          "n": 7
        },
        "grammar": {
          "words": 142,
          "avg_sent": 23.7,
          "avg_wlen": 5.2,
          "long9": 18.3,
          "fk": 14.3,
          "n": 1
        },
        "vocab": {
          "words": 168,
          "avg_sent": 28.0,
          "avg_wlen": 4.1,
          "long9": 4.8,
          "fk": 11.0,
          "n": 1
        },
        "blank": {
          "words": 143.8,
          "avg_sent": 20.7,
          "avg_wlen": 4.7,
          "long9": 8.5,
          "fk": 10.4,
          "n": 4
        },
        "order": {
          "words": 167,
          "avg_sent": 24.0,
          "avg_wlen": 4.3,
          "long9": 6.3,
          "fk": 10.8,
          "n": 2
        },
        "insert": {
          "words": 157,
          "avg_sent": 21.1,
          "avg_wlen": 5.0,
          "long9": 12.3,
          "fk": 12.1,
          "n": 2
        },
        "summary": {
          "words": 189,
          "avg_sent": 31.5,
          "avg_wlen": 4.8,
          "long9": 12.7,
          "fk": 16.0,
          "n": 1
        },
        "long_a": {
          "words": 213,
          "avg_sent": 21.3,
          "avg_wlen": 5.4,
          "long9": 19.2,
          "fk": 14.7,
          "n": 1
        },
        "long_b": {
          "words": 257,
          "avg_sent": 11.7,
          "avg_wlen": 4.8,
          "long9": 8.9,
          "fk": 7.7,
          "n": 1
        },
        "practical": {
          "words": 77.8,
          "avg_sent": 11.8,
          "avg_wlen": 4.7,
          "long9": 7.8,
          "fk": 7.4,
          "n": 4
        }
      }
    },
    "2": {
      "core": {
        "words": {
          "p25": 147.2,
          "med": 163.0,
          "p75": 172.8,
          "min": 120,
          "max": 178
        },
        "avg_sent": {
          "p25": 16.9,
          "med": 21.8,
          "p75": 25.2,
          "min": 13.3,
          "max": 35.2
        },
        "avg_wlen": {
          "p25": 4.7,
          "med": 4.8,
          "p75": 5.1,
          "min": 4.23,
          "max": 5.37
        },
        "long9": {
          "p25": 9.7,
          "med": 11.9,
          "p75": 13.0,
          "min": 5.1,
          "max": 17.4
        },
        "fk": {
          "p25": 10.4,
          "med": 12.2,
          "p75": 13.5,
          "min": 6.2,
          "max": 17.6
        }
      },
      "foot": {
        "mean": 0.9,
        "max": 3,
        "zero_ratio": 0.44
      },
      "groups": {
        "general": {
          "words": 150.4,
          "avg_sent": 20.2,
          "avg_wlen": 4.7,
          "long9": 10.4,
          "fk": 10.7,
          "n": 7
        },
        "grammar": {
          "words": 177,
          "avg_sent": 29.5,
          "avg_wlen": 5.1,
          "long9": 13.0,
          "fk": 15.9,
          "n": 1
        },
        "vocab": {
          "words": 178,
          "avg_sent": 25.4,
          "avg_wlen": 5.1,
          "long9": 17.4,
          "fk": 14.1,
          "n": 1
        },
        "blank": {
          "words": 145.5,
          "avg_sent": 24.1,
          "avg_wlen": 4.8,
          "long9": 11.0,
          "fk": 13.0,
          "n": 4
        },
        "order": {
          "words": 173.5,
          "avg_sent": 16.9,
          "avg_wlen": 4.8,
          "long9": 10.4,
          "fk": 9.2,
          "n": 2
        },
        "insert": {
          "words": 162,
          "avg_sent": 23.1,
          "avg_wlen": 5.3,
          "long9": 12.9,
          "fk": 13.9,
          "n": 2
        },
        "summary": {
          "words": 173,
          "avg_sent": 24.7,
          "avg_wlen": 4.7,
          "long9": 12.7,
          "fk": 13.7,
          "n": 1
        },
        "long_a": {
          "words": 217,
          "avg_sent": 16.7,
          "avg_wlen": 5.0,
          "long9": 14.3,
          "fk": 10.3,
          "n": 1
        },
        "long_b": {
          "words": 328,
          "avg_sent": 10.6,
          "avg_wlen": 4.4,
          "long9": 4.0,
          "fk": 5.8,
          "n": 1
        },
        "practical": {
          "words": 98,
          "avg_sent": 13.3,
          "avg_wlen": 4.4,
          "long9": 7.8,
          "fk": 7.0,
          "n": 4
        }
      }
    },
    "3": {
      "core": {
        "words": {
          "p25": 166.0,
          "med": 170.0,
          "p75": 181.5,
          "min": 125,
          "max": 193
        },
        "avg_sent": {
          "p25": 20.2,
          "med": 23.4,
          "p75": 24.7,
          "min": 14.3,
          "max": 34.2
        },
        "avg_wlen": {
          "p25": 5.1,
          "med": 5.2,
          "p75": 5.3,
          "min": 4.56,
          "max": 6.05
        },
        "long9": {
          "p25": 13.0,
          "med": 15.0,
          "p75": 17.0,
          "min": 10.5,
          "max": 27.5
        },
        "fk": {
          "p25": 12.6,
          "med": 13.4,
          "p75": 15.2,
          "min": 9.0,
          "max": 18.5
        }
      },
      "foot": {
        "mean": 1.7,
        "max": 3,
        "zero_ratio": 0.17
      },
      "groups": {
        "general": {
          "words": 162.4,
          "avg_sent": 20.9,
          "avg_wlen": 5.3,
          "long9": 15.7,
          "fk": 13.4,
          "n": 7
        },
        "grammar": {
          "words": 162,
          "avg_sent": 20.2,
          "avg_wlen": 5.3,
          "long9": 13.0,
          "fk": 13.4,
          "n": 1
        },
        "vocab": {
          "words": 183,
          "avg_sent": 30.5,
          "avg_wlen": 5.1,
          "long9": 12.6,
          "fk": 16.2,
          "n": 1
        },
        "blank": {
          "words": 156.8,
          "avg_sent": 21.8,
          "avg_wlen": 5.1,
          "long9": 16.9,
          "fk": 13.6,
          "n": 4
        },
        "order": {
          "words": 182,
          "avg_sent": 23.1,
          "avg_wlen": 5.2,
          "long9": 17.0,
          "fk": 13.6,
          "n": 2
        },
        "insert": {
          "words": 189,
          "avg_sent": 23.6,
          "avg_wlen": 5.0,
          "long9": 13.8,
          "fk": 13.0,
          "n": 2
        },
        "summary": {
          "words": 171,
          "avg_sent": 34.2,
          "avg_wlen": 5.2,
          "long9": 16.4,
          "fk": 18.5,
          "n": 1
        },
        "long_a": {
          "words": 250,
          "avg_sent": 25.0,
          "avg_wlen": 4.5,
          "long9": 10.0,
          "fk": 11.7,
          "n": 1
        },
        "long_b": {
          "words": 372,
          "avg_sent": 13.8,
          "avg_wlen": 4.5,
          "long9": 4.6,
          "fk": 6.8,
          "n": 1
        },
        "practical": {
          "words": 107,
          "avg_sent": 14.3,
          "avg_wlen": 4.7,
          "long9": 9.9,
          "fk": 8.7,
          "n": 4
        }
      }
    }
  },
  },
  sep: {
    label: "9월 모의고사 (고1·고2 전국연합 / 고3 평가원 모의평가 실측)",
    source: "2026학년도 9월 고1·고2 전국연합학력평가, 2027학년도 대학수학능력시험 9월 모의평가 영어 영역 문제지",
    grades: {
    "1": {
      "core": {
        "words": {
          "p25": 161.5,
          "med": 165.0,
          "p75": 172.5,
          "min": 125,
          "max": 208
        },
        "avg_sent": {
          "p25": 16.9,
          "med": 18.2,
          "p75": 20.8,
          "min": 14.9,
          "max": 28.8
        },
        "avg_wlen": {
          "p25": 4.6,
          "med": 4.8,
          "p75": 4.9,
          "min": 4.4,
          "max": 5.19
        },
        "long9": {
          "p25": 8.7,
          "med": 10.3,
          "p75": 11.9,
          "min": 4.9,
          "max": 18.1
        },
        "fk": {
          "p25": 9.4,
          "med": 11.2,
          "p75": 12.3,
          "min": 7.6,
          "max": 13.9
        }
      },
      "foot": {
        "mean": 1.4,
        "max": 2,
        "zero_ratio": 0.06
      },
      "groups": {
        "general": {
          "words": 170.7,
          "avg_sent": 21.1,
          "avg_wlen": 4.7,
          "long9": 9.7,
          "fk": 11.1,
          "n": 7
        },
        "grammar": {
          "words": 174,
          "avg_sent": 17.4,
          "avg_wlen": 4.9,
          "long9": 10.9,
          "fk": 11.2,
          "n": 1
        },
        "vocab": {
          "words": 165,
          "avg_sent": 15.0,
          "avg_wlen": 4.6,
          "long9": 9.1,
          "fk": 7.6,
          "n": 1
        },
        "blank": {
          "words": 156.8,
          "avg_sent": 20.1,
          "avg_wlen": 4.7,
          "long9": 8.7,
          "fk": 10.4,
          "n": 4
        },
        "order": {
          "words": 168,
          "avg_sent": 16.9,
          "avg_wlen": 5.0,
          "long9": 14.5,
          "fk": 10.9,
          "n": 2
        },
        "insert": {
          "words": 145,
          "avg_sent": 19.2,
          "avg_wlen": 5.0,
          "long9": 12.8,
          "fk": 11.2,
          "n": 2
        },
        "summary": {
          "words": 208,
          "avg_sent": 18.9,
          "avg_wlen": 5.0,
          "long9": 16.3,
          "fk": 12.0,
          "n": 1
        },
        "long_a": {
          "words": 221,
          "avg_sent": 18.4,
          "avg_wlen": 5.2,
          "long9": 12.2,
          "fk": 10.9,
          "n": 1
        },
        "long_b": {
          "words": 359,
          "avg_sent": 17.1,
          "avg_wlen": 4.1,
          "long9": 1.1,
          "fk": 7.1,
          "n": 1
        },
        "practical": {
          "words": 104.2,
          "avg_sent": 12.0,
          "avg_wlen": 5.3,
          "long9": 13.7,
          "fk": 9.0,
          "n": 4
        }
      }
    },
    "2": {
      "core": {
        "words": {
          "p25": 137.0,
          "med": 160.0,
          "p75": 170.2,
          "min": 121,
          "max": 185
        },
        "avg_sent": {
          "p25": 18.9,
          "med": 20.6,
          "p75": 24.3,
          "min": 14.7,
          "max": 34.4
        },
        "avg_wlen": {
          "p25": 4.8,
          "med": 4.9,
          "p75": 5.3,
          "min": 4.3,
          "max": 5.89
        },
        "long9": {
          "p25": 10.5,
          "med": 12.1,
          "p75": 14.3,
          "min": 0.8,
          "max": 28.6
        },
        "fk": {
          "p25": 10.4,
          "med": 13.2,
          "p75": 14.8,
          "min": 7.9,
          "max": 16.9
        }
      },
      "foot": {
        "mean": 1.1,
        "max": 3,
        "zero_ratio": 0.28
      },
      "groups": {
        "general": {
          "words": 147,
          "avg_sent": 20.2,
          "avg_wlen": 4.9,
          "long9": 10.2,
          "fk": 11.4,
          "n": 7
        },
        "grammar": {
          "words": 143,
          "avg_sent": 20.4,
          "avg_wlen": 4.8,
          "long9": 10.5,
          "fk": 11.6,
          "n": 1
        },
        "vocab": {
          "words": 183,
          "avg_sent": 30.5,
          "avg_wlen": 5.2,
          "long9": 12.0,
          "fk": 16.2,
          "n": 1
        },
        "blank": {
          "words": 158,
          "avg_sent": 20.9,
          "avg_wlen": 4.9,
          "long9": 12.7,
          "fk": 11.7,
          "n": 4
        },
        "order": {
          "words": 176,
          "avg_sent": 27.2,
          "avg_wlen": 5.2,
          "long9": 13.6,
          "fk": 15.5,
          "n": 2
        },
        "insert": {
          "words": 146.5,
          "avg_sent": 18.9,
          "avg_wlen": 5.7,
          "long9": 21.5,
          "fk": 14.4,
          "n": 2
        },
        "summary": {
          "words": 161,
          "avg_sent": 32.2,
          "avg_wlen": 4.7,
          "long9": 7.5,
          "fk": 14.7,
          "n": 1
        },
        "long_a": {
          "words": 200,
          "avg_sent": 25.0,
          "avg_wlen": 5.7,
          "long9": 25.0,
          "fk": 17.1,
          "n": 1
        },
        "long_b": {
          "words": 364,
          "avg_sent": 17.3,
          "avg_wlen": 4.2,
          "long9": 3.0,
          "fk": 7.4,
          "n": 1
        },
        "practical": {
          "words": 119.2,
          "avg_sent": 12.7,
          "avg_wlen": 4.8,
          "long9": 9.0,
          "fk": 7.6,
          "n": 4
        }
      }
    },
    "3": {
      "core": {
        "words": {
          "p25": 159.0,
          "med": 169.5,
          "p75": 176.2,
          "min": 139,
          "max": 194
        },
        "avg_sent": {
          "p25": 19.9,
          "med": 23.6,
          "p75": 26.3,
          "min": 12.6,
          "max": 32.3
        },
        "avg_wlen": {
          "p25": 4.8,
          "med": 5.0,
          "p75": 5.1,
          "min": 4.39,
          "max": 5.86
        },
        "long9": {
          "p25": 10.1,
          "med": 12.5,
          "p75": 14.5,
          "min": 7.9,
          "max": 21.4
        },
        "fk": {
          "p25": 11.9,
          "med": 12.8,
          "p75": 15.0,
          "min": 7.9,
          "max": 17.4
        }
      },
      "foot": {
        "mean": 0.8,
        "max": 2,
        "zero_ratio": 0.44
      },
      "groups": {
        "general": {
          "words": 162.1,
          "avg_sent": 23.5,
          "avg_wlen": 5.1,
          "long9": 14.0,
          "fk": 13.9,
          "n": 7
        },
        "grammar": {
          "words": 162,
          "avg_sent": 18.0,
          "avg_wlen": 5.3,
          "long9": 14.2,
          "fk": 11.3,
          "n": 1
        },
        "vocab": {
          "words": 171,
          "avg_sent": 24.4,
          "avg_wlen": 4.7,
          "long9": 8.8,
          "fk": 11.8,
          "n": 1
        },
        "blank": {
          "words": 166.2,
          "avg_sent": 20.8,
          "avg_wlen": 4.7,
          "long9": 9.4,
          "fk": 10.5,
          "n": 4
        },
        "order": {
          "words": 173.5,
          "avg_sent": 23.4,
          "avg_wlen": 5.0,
          "long9": 10.8,
          "fk": 13.1,
          "n": 2
        },
        "insert": {
          "words": 178,
          "avg_sent": 25.5,
          "avg_wlen": 5.5,
          "long9": 18.6,
          "fk": 16.0,
          "n": 2
        },
        "summary": {
          "words": 177,
          "avg_sent": 22.1,
          "avg_wlen": 4.8,
          "long9": 13.6,
          "fk": 12.4,
          "n": 1
        },
        "long_a": {
          "words": 243,
          "avg_sent": 24.3,
          "avg_wlen": 5.3,
          "long9": 15.6,
          "fk": 14.3,
          "n": 1
        },
        "long_b": {
          "words": 344,
          "avg_sent": 13.8,
          "avg_wlen": 4.2,
          "long9": 4.4,
          "fk": 6.3,
          "n": 1
        },
        "practical": {
          "words": 112.5,
          "avg_sent": 14.2,
          "avg_wlen": 4.7,
          "long9": 7.4,
          "fk": 7.4,
          "n": 4
        }
      }
    }
  },
  },
};

// @split-body-end
export { EXAM_DIFFICULTY_PROFILES }; // @split-export
