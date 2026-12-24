import { RoastFindingSchema, scanForContactDetails } from '@tempercv/shared';
import { describe, expect, it } from 'vitest';
import {
  checkKeywordGaps,
  extractJdKeywords,
  JD_KEYWORD_LABELS,
  JD_KEYWORDS_VERSION,
} from './keywords';

const required = (jd: string) => extractJdKeywords(jd).required;
const kw = (req: string[], pref: string[] = []) => ({
  version: JD_KEYWORDS_VERSION,
  required: req,
  preferred: pref,
});
const clean = { urls: 0, emails: 0, phones: 0 };

describe('extractJdKeywords', () => {
  it('splits by headings and switches back', () => {
    const jd = [
      'Requirements:',
      '- Java and Spring Boot',
      'Nice to have',
      '- Docker',
      '- Kubernetes',
      'Responsibilities:',
      '- Build REST APIs',
      'Bonus: AWS',
    ].join('\n');
    expect(extractJdKeywords(jd)).toEqual(
      kw(['Java', 'Spring Boot', 'REST APIs'], ['Docker', 'Kubernetes', 'AWS']),
    );
  });

  it('makes only the sentence with an inline cue preferred', () => {
    const jd =
      'You know Python. Docker is a plus. Redis preferred; SQL needed.';
    expect(extractJdKeywords(jd)).toEqual(
      kw(['Python', 'SQL'], ['Docker', 'Redis']),
    );
  });

  it('keeps a keyword found in both as required only', () => {
    expect(
      extractJdKeywords('Skills:\nPython\nPreferred:\nPython, Git'),
    ).toEqual(kw(['Python'], ['Git']));
  });

  it('normalises aliases, dedupes, keeps first-appearance order', () => {
    expect(
      required(
        'JS, Postgres, k8s, ReactJS, React.js, Node.js, JavaScript, PostgreSQL',
      ),
    ).toEqual(['JavaScript', 'PostgreSQL', 'Kubernetes', 'React', 'NodeJS']);
    expect(
      required('ASP.NET and Socket.io, DSA, object-oriented programming'),
    ).toEqual(['ASP NET', 'SocketIO', 'Data Structures', 'Algorithms', 'OOP']);
  });

  it('does not double count contained names', () => {
    expect(required('React Native, SQL Server, GitHub Actions, NoSQL')).toEqual(
      ['React Native', 'SQL Server', 'GitHub Actions', 'NoSQL'],
    );
  });

  it('ignores ambiguous words in ordinary English', () => {
    const jd = [
      'Go above and beyond. We go the extra mile, so go ahead and apply.',
      'Spring 2027 internship. Express your ideas and excel in a swift, fast team.',
      'React quickly to issues and enjoy the rest of your day. No rust on your skills.',
      'Work with C-level leaders in R&D, Washington D.C. Spark innovation at every node.',
      'Grade A, B or C students welcome. Excel at communication, Go getters.',
    ].join('\n');
    expect(extractJdKeywords(jd)).toEqual(kw([]));
  });

  it('does not let a list anchor a verb that runs on into prose', () => {
    expect(required('We use Python, go ahead and Excel in your role.')).toEqual(
      ['Python'],
    );
  });

  it('extracts ambiguous words when they are clearly skills', () => {
    expect(required('Languages: C, C++, C#, Go, Rust, R and Swift.')).toEqual([
      'C',
      'C++',
      'C#',
      'Go',
      'Rust',
      'R',
      'Swift',
    ]);
    expect(required('Java, Spring, Express, REST, Excel')).toEqual([
      'Java',
      'Spring',
      'ExpressJS',
      'REST APIs',
      'Excel',
    ]);
    expect(
      required('Golang and the Spring Framework; RESTful services'),
    ).toEqual(['Go', 'Spring', 'REST APIs']);
  });

  it('keeps Java and JavaScript, SQL and MySQL apart', () => {
    expect(required('JavaScript and MySQL')).toEqual(['JavaScript', 'MySQL']);
  });

  it('skips what the JD says is not required', () => {
    expect(required('Java is not required.')).toEqual([]);
  });

  it('is deterministic and handles long hostile input quickly', () => {
    const jd = `${'Go, '.repeat(2000)}Java ${' -'.repeat(4000)}`;
    const start = performance.now();
    expect(extractJdKeywords(jd)).toEqual(extractJdKeywords(jd));
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

describe('checkKeywordGaps', () => {
  it('returns at most one major and one minor finding', () => {
    const findings = checkKeywordGaps(
      kw(['Java', 'Docker'], ['AWS', 'Redis']),
      ['Python'],
    );
    expect(findings.map((f) => f.severity)).toEqual(['major', 'minor']);
    for (const f of findings) {
      expect(RoastFindingSchema.parse(f)).toMatchObject({
        check: 'jd.keyword_gaps',
        category: 'missing_information',
        quote: null,
        itemRef: null,
      });
    }
    expect(findings[0]?.neutralReason).toContain('Java, Docker');
  });

  it('reports nothing when nothing is missing or there are no keywords', () => {
    expect(checkKeywordGaps(kw(['Java'], ['Git']), ['Java', 'GitHub'])).toEqual(
      [],
    );
    expect(checkKeywordGaps(kw([]), ['Java'])).toEqual([]);
  });

  it('is word bounded', () => {
    expect(checkKeywordGaps(kw(['Java']), ['JavaScript'])).toHaveLength(1);
    expect(checkKeywordGaps(kw(['C']), ['C++, C#'])).toHaveLength(1);
    expect(checkKeywordGaps(kw(['SQL']), ['NoSQL'])).toHaveLength(1);
    expect(checkKeywordGaps(kw(['Git']), ['digital'])).toHaveLength(1);
  });

  it('is lenient about how the resume says it', () => {
    const resume = [
      'Skills: Golang, C, R, postgres, k8s, reactjs, express',
      'Built a REST API with Next.js and ASP.NET on EC2',
      'Solved DSA problems; wrote Jest tests',
    ];
    const wanted = [
      'Go',
      'C',
      'R',
      'SQL',
      'Kubernetes',
      'React',
      'ExpressJS',
      'NodeJS',
      'JavaScript',
      'REST APIs',
      'NextJS',
      '.NET',
      'AWS',
      'Data Structures',
      'Algorithms',
      'Testing',
    ];
    expect(checkKeywordGaps(kw(wanted), resume)).toEqual([]);
  });

  it('caps the named keywords', () => {
    const [finding] = checkKeywordGaps(kw(JD_KEYWORD_LABELS.slice(0, 13)), []);
    expect(finding?.neutralReason).toContain('and 3 more');
  });

  it('never trips the contact-detail scanner', () => {
    expect(scanForContactDetails(JD_KEYWORD_LABELS.join(', '))).toEqual(clean);
    for (const label of JD_KEYWORD_LABELS) {
      expect(scanForContactDetails(label)).toEqual(clean);
    }
    for (let i = 0; i < JD_KEYWORD_LABELS.length; i += 10) {
      const block = JD_KEYWORD_LABELS.slice(i, i + 10);
      for (const f of checkKeywordGaps(kw(block, block), [])) {
        expect(
          scanForContactDetails(`${f.neutralReason} ${f.fixDirection}`),
        ).toEqual(clean);
      }
    }
  });

  it('can find every label it can report when the resume spells the label', () => {
    for (const label of JD_KEYWORD_LABELS) {
      expect(
        checkKeywordGaps(kw([label]), [`Skills: ${label}`]),
        label,
      ).toEqual([]);
    }
  });
});

describe('alternative lists ask for one, not all', () => {
  const required = (jd: string) => extractJdKeywords(jd).required;
  const gaps = (jd: string, resume: string) =>
    checkKeywordGaps(extractJdKeywords(jd), [resume]);

  it('treats or, slash, one-of and such-as lists as a single entry', () => {
    expect(required('Java, Python, C++ or Go.')).toEqual([
      'Java or Python or C++ or Go',
    ]);
    expect(required('React/Angular experience')).toEqual(['React or Angular']);
    expect(required('One of Java, Python.')).toEqual(['Java or Python']);
    expect(required('A cloud, e.g. AWS, Azure')).toEqual(['AWS or Azure']);
    expect(gaps('Java, Python, C++ or Go.', 'Skills: Java')).toEqual([]);
    expect(
      gaps('Java or Python.', 'Skills: Docker')[0].neutralReason,
    ).toContain('Java or Python');
  });

  it('"and" lists still ask for each, and end a choice', () => {
    expect(required('Java and Python, Docker')).toEqual([
      'Java',
      'Python',
      'Docker',
    ]);
    expect(required('Java or Python, and SQL.')).toEqual([
      'Java or Python',
      'SQL',
    ]);
  });

  it('skips an open-ended list it cannot check', () => {
    expect(required('React or a similar framework. Docker.')).toEqual([
      'Docker',
    ]);
  });

  it('drops a choice already covered by a named skill', () => {
    expect(required('Python. Java or Python.')).toEqual(['Python']);
  });
});

describe('negations and company sections', () => {
  it.each([
    'We do not use PHP.',
    "We don't use PHP.",
    'No experience with Java required.',
    'No prior knowledge of Java or Python is needed.',
  ])('%s', (jd) => {
    expect(extractJdKeywords(jd)).toEqual(kw([]));
  });

  it('ignores About, company and benefits sections', () => {
    const jd = [
      'About us',
      'Our clients include Android and iOS teams.',
      'Requirements:',
      '- Java',
      'Perks and benefits:',
      '- Free AWS credits',
    ].join('\n');
    expect(extractJdKeywords(jd)).toEqual(kw(['Java']));
    expect(extractJdKeywords('About us: we build Android apps.')).toEqual(
      kw([]),
    );
    expect(required('About the role\nWrite Java.')).toEqual(['Java']);
  });

  it('counts only labelled text when the JD has headings', () => {
    expect(extractJdKeywords('We love Docker.\nRequirements:\nJava')).toEqual(
      kw(['Java']),
    );
    expect(required('We love Docker.\nJava')).toEqual(['Docker', 'Java']);
  });
});
