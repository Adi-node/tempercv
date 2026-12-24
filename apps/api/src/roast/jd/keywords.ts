/**
 * P2.8b — job-description keywords and keyword gaps, by code only.
 *
 * Blueprint (Feature 1): "With a job description, keyword gaps and
 * irrelevant content are added." Blueprint (job_descriptions): "Keywords
 * split into required and preferred, cached". "Code does every check that
 * code can do exactly" — so this is a curated vocabulary, pure functions,
 * no LLM. "ATS help is honest: parse safety and keyword match, never a
 * made-up ATS score" — no score, no percentage, and never advice to claim
 * a skill the student might not have.
 *
 * A false keyword or false gap accuses a student wrongly, so the two sides
 * are deliberately unequal: reading the JD is strict (ambiguous words need
 * evidence that they are meant as a skill), matching the resume is lenient.
 */
import type { JdKeywords, RoastFinding } from '@tempercv/shared';

export const JD_KEYWORDS_VERSION = 'v2';

interface Skill {
  /** Display label. Must never look like a contact detail (no "x.io"). */
  label: string;
  /** Unambiguous spellings, any case. */
  any?: string[];
  /** Spellings that count in a JD only with exactly this casing. */
  exact?: string[];
  /** Ambiguous words: count in a JD only inside a list of other skills. */
  listed?: string[];
  /** Extra spellings accepted on the resume only, any case. */
  resume?: string[];
  /** Extra spellings accepted on the resume only, exact casing. */
  resumeExact?: string[];
  /** Skills that having this one on a resume also satisfies. */
  implies?: string[];
  /** A JD match followed by this is ordinary English, not the skill. */
  unlessNext?: RegExp;
}

const SKILLS: Skill[] = [
  // Languages
  { label: 'Java', any: ['java', 'core java'] },
  {
    label: 'JavaScript',
    any: ['javascript', 'java script', 'ecmascript', 'es6'],
    exact: ['JS'],
    resume: ['js'],
  },
  { label: 'TypeScript', any: ['typescript'], implies: ['JavaScript'] },
  { label: 'Python', any: ['python', 'python3'] },
  {
    label: 'C',
    listed: ['C'],
    any: ['c programming', 'c language'],
    resumeExact: ['C'],
  },
  { label: 'C++', any: ['c++', 'cpp'] },
  { label: 'C#', any: ['c#', 'c sharp', 'csharp'] },
  {
    label: 'Go',
    any: ['golang', 'go programming', 'go language'],
    listed: ['Go'],
    resumeExact: ['Go', 'GO'],
  },
  { label: 'Rust', listed: ['Rust'], resume: ['rust'] },
  {
    label: 'R',
    listed: ['R'],
    any: ['r programming', 'rstudio'],
    resumeExact: ['R'],
  },
  { label: 'Swift', listed: ['Swift'], any: ['swiftui'], resume: ['swift'] },
  { label: 'Kotlin', any: ['kotlin'] },
  { label: 'PHP', any: ['php'] },
  { label: 'Ruby', exact: ['Ruby'], resume: ['ruby'] },
  { label: 'Scala', exact: ['Scala'], resume: ['scala'] },
  { label: 'Dart', listed: ['Dart'], resume: ['dart'] },
  { label: 'MATLAB', any: ['matlab'] },
  {
    label: 'Bash',
    any: ['shell scripting', 'bash scripting'],
    exact: ['Bash'],
    resume: ['bash', 'shell'],
  },
  { label: 'SQL', any: ['sql'] },

  // Web
  { label: 'HTML', any: ['html', 'html5'] },
  { label: 'CSS', any: ['css', 'css3'] },
  {
    label: 'Sass',
    any: ['scss'],
    exact: ['Sass', 'SASS'],
    resume: ['sass'],
    implies: ['CSS'],
  },
  {
    label: 'Tailwind CSS',
    any: ['tailwind', 'tailwindcss', 'tailwind css'],
    implies: ['CSS'],
  },
  {
    label: 'Bootstrap',
    exact: ['Bootstrap'],
    resume: ['bootstrap'],
    implies: ['CSS'],
  },
  {
    label: 'React',
    any: ['react.js', 'reactjs', 'react js'],
    exact: ['React'],
    resume: ['react'],
    unlessNext:
      /^\s+(?:to|quickly|fast|swiftly|promptly|well|appropriately|effectively)\b/i,
    implies: ['JavaScript'],
  },
  { label: 'Redux', any: ['redux'] },
  {
    label: 'NextJS',
    any: ['next.js', 'nextjs'],
    exact: ['Next JS'],
    implies: ['React', 'JavaScript'],
  },
  {
    label: 'Angular',
    any: ['angularjs', 'angular.js'],
    exact: ['Angular'],
    resume: ['angular'],
  },
  {
    label: 'Vue',
    any: ['vue.js', 'vuejs'],
    exact: ['Vue'],
    resume: ['vue'],
    implies: ['JavaScript'],
  },
  { label: 'Svelte', any: ['svelte', 'sveltekit'] },
  { label: 'jQuery', any: ['jquery'], implies: ['JavaScript'] },
  {
    label: 'NodeJS',
    any: ['node.js', 'nodejs', 'node js'],
    listed: ['Node'],
    resume: ['node'],
    implies: ['JavaScript'],
  },
  {
    label: 'ExpressJS',
    any: ['express.js', 'expressjs', 'express js'],
    listed: ['Express'],
    resume: ['express'],
    implies: ['NodeJS', 'JavaScript'],
  },
  { label: 'Django', any: ['django'], implies: ['Python'] },
  { label: 'Flask', exact: ['Flask'], resume: ['flask'], implies: ['Python'] },
  { label: 'FastAPI', any: ['fastapi', 'fast api'], implies: ['Python'] },
  {
    label: 'Spring Boot',
    any: ['spring boot', 'springboot'],
    implies: ['Spring', 'Java'],
  },
  {
    label: 'Spring',
    any: ['spring framework', 'spring mvc'],
    listed: ['Spring'],
    resume: ['spring'],
  },
  { label: 'Hibernate', exact: ['Hibernate'], resume: ['hibernate'] },
  { label: '.NET', any: ['.net', 'dotnet', '.net core'] },
  {
    label: 'ASP NET',
    any: ['asp.net', 'asp net', 'asp.net core'],
    implies: ['.NET'],
  },
  { label: 'Laravel', any: ['laravel'], implies: ['PHP'] },
  {
    label: 'Ruby on Rails',
    any: ['ruby on rails'],
    exact: ['Rails'],
    implies: ['Ruby'],
  },
  { label: 'GraphQL', any: ['graphql'] },
  {
    label: 'REST APIs',
    any: [
      'rest api',
      'rest apis',
      'restful',
      'restful api',
      'restful apis',
      'rest services',
      'rest web services',
      'rest based',
    ],
    listed: ['REST'],
    resume: ['rest apis'],
    resumeExact: ['REST'],
  },
  {
    label: 'SocketIO',
    any: ['socket.io', 'socketio'],
    implies: ['WebSockets'],
  },
  { label: 'WebSockets', any: ['websocket', 'websockets', 'web sockets'] },
  { label: 'Webpack', any: ['webpack'] },

  // Mobile
  { label: 'Android', any: ['android'] },
  { label: 'iOS', exact: ['iOS'], resume: ['ios'] },
  {
    label: 'React Native',
    any: ['react native'],
    implies: ['React', 'JavaScript'],
  },
  { label: 'Flutter', exact: ['Flutter'], resume: ['flutter'] },
  { label: 'Firebase', any: ['firebase'] },

  // Databases
  { label: 'MySQL', any: ['mysql'], implies: ['SQL'] },
  {
    label: 'PostgreSQL',
    any: ['postgresql', 'postgres', 'postgre sql'],
    implies: ['SQL'],
  },
  { label: 'SQLite', any: ['sqlite'], implies: ['SQL'] },
  {
    label: 'SQL Server',
    any: ['sql server', 'mssql', 'ms sql'],
    implies: ['SQL'],
  },
  {
    label: 'Oracle Database',
    any: ['oracle database', 'oracle db', 'pl/sql', 'plsql'],
    implies: ['SQL'],
  },
  { label: 'NoSQL', any: ['nosql', 'no sql'] },
  {
    label: 'MongoDB',
    any: ['mongodb', 'mongo db', 'mongo'],
    implies: ['NoSQL'],
  },
  { label: 'Redis', any: ['redis'] },
  {
    label: 'Cassandra',
    exact: ['Cassandra'],
    resume: ['cassandra'],
    implies: ['NoSQL'],
  },
  {
    label: 'DynamoDB',
    any: ['dynamodb', 'dynamo db'],
    implies: ['NoSQL', 'AWS'],
  },
  { label: 'Elasticsearch', any: ['elasticsearch', 'elastic search'] },

  // Cloud, devops, tools
  {
    label: 'AWS',
    any: ['aws', 'amazon web services'],
    resume: ['ec2', 's3', 'aws lambda'],
  },
  { label: 'Azure', any: ['azure'] },
  {
    label: 'Google Cloud',
    any: ['google cloud', 'google cloud platform'],
    exact: ['GCP'],
    resume: ['gcp'],
  },
  { label: 'Docker', any: ['docker', 'dockerfile', 'docker compose'] },
  { label: 'Kubernetes', any: ['kubernetes', 'k8s'] },
  { label: 'Terraform', any: ['terraform'] },
  { label: 'Ansible', any: ['ansible'] },
  {
    label: 'Jenkins',
    exact: ['Jenkins'],
    resume: ['jenkins'],
    implies: ['CI/CD'],
  },
  {
    label: 'GitHub Actions',
    any: ['github actions'],
    implies: ['CI/CD', 'Git'],
  },
  {
    label: 'CI/CD',
    any: [
      'ci/cd',
      'ci cd',
      'cicd',
      'continuous integration',
      'continuous delivery',
      'continuous deployment',
    ],
    resume: ['gitlab ci'],
  },
  { label: 'Git', any: ['git'] },
  { label: 'GitHub', any: ['github'], implies: ['Git'] },
  { label: 'GitLab', any: ['gitlab'], implies: ['Git'] },
  {
    label: 'Linux',
    any: ['linux'],
    resume: ['ubuntu', 'debian', 'fedora', 'centos', 'arch linux'],
  },
  { label: 'Unix', any: ['unix'] },
  { label: 'Nginx', any: ['nginx'] },
  {
    label: 'Kafka',
    any: ['apache kafka'],
    exact: ['Kafka'],
    resume: ['kafka'],
  },
  { label: 'RabbitMQ', any: ['rabbitmq', 'rabbit mq'] },
  { label: 'Postman', exact: ['Postman'], resume: ['postman'] },
  { label: 'Jira', any: ['jira'] },
  { label: 'Figma', any: ['figma'] },
  { label: 'Power BI', any: ['power bi', 'powerbi'] },
  { label: 'Tableau', exact: ['Tableau'], resume: ['tableau'] },
  {
    label: 'Excel',
    any: ['ms excel', 'microsoft excel', 'advanced excel'],
    listed: ['Excel'],
    resume: ['excel'],
  },

  // CS fundamentals and practices
  {
    label: 'Data Structures',
    any: ['data structures', 'data structure', 'dsa'],
  },
  { label: 'Algorithms', any: ['algorithms', 'dsa'], resume: ['algorithm'] },
  {
    label: 'OOP',
    any: [
      'oop',
      'oops',
      'object oriented programming',
      'object oriented design',
      'object oriented',
    ],
  },
  { label: 'System Design', any: ['system design', 'systems design'] },
  {
    label: 'Operating Systems',
    any: ['operating systems', 'operating system'],
  },
  {
    label: 'DBMS',
    any: [
      'dbms',
      'rdbms',
      'database management systems',
      'database management system',
    ],
  },
  {
    label: 'Computer Networks',
    any: ['computer networks', 'computer networking'],
  },
  {
    label: 'Microservices',
    any: ['microservices', 'microservice', 'micro services'],
  },
  {
    label: 'Testing',
    any: [
      'unit testing',
      'unit tests',
      'integration testing',
      'integration tests',
      'automated testing',
      'automated tests',
      'test automation',
      'software testing',
      'test driven development',
      'tdd',
    ],
    resume: ['testing', 'test cases'],
  },
  { label: 'Jest', exact: ['Jest'], resume: ['jest'], implies: ['Testing'] },
  { label: 'JUnit', any: ['junit'], implies: ['Testing'] },
  { label: 'PyTest', any: ['pytest'], implies: ['Testing', 'Python'] },
  { label: 'Selenium', any: ['selenium'], implies: ['Testing'] },
  {
    label: 'Cypress',
    exact: ['Cypress'],
    resume: ['cypress'],
    implies: ['Testing'],
  },
  {
    label: 'Playwright',
    exact: ['Playwright'],
    resume: ['playwright'],
    implies: ['Testing'],
  },
  {
    label: 'Agile',
    any: [
      'agile methodology',
      'agile methodologies',
      'agile development',
      'scrum',
    ],
    resume: ['agile'],
  },

  // Data and ML
  {
    label: 'Machine Learning',
    any: ['machine learning'],
    exact: ['ML'],
    resume: ['ml'],
  },
  {
    label: 'Deep Learning',
    any: ['deep learning'],
    implies: ['Machine Learning'],
  },
  {
    label: 'NLP',
    any: ['natural language processing'],
    exact: ['NLP'],
    resume: ['nlp'],
  },
  { label: 'Computer Vision', any: ['computer vision'] },
  { label: 'Data Analysis', any: ['data analysis', 'data analytics'] },
  {
    label: 'Pandas',
    exact: ['Pandas'],
    resume: ['pandas'],
    implies: ['Python'],
  },
  { label: 'NumPy', any: ['numpy'], implies: ['Python'] },
  {
    label: 'Scikit-learn',
    any: ['scikit learn', 'sklearn'],
    implies: ['Machine Learning', 'Python'],
  },
  { label: 'TensorFlow', any: ['tensorflow'], implies: ['Machine Learning'] },
  { label: 'PyTorch', any: ['pytorch'], implies: ['Machine Learning'] },
  { label: 'Keras', any: ['keras'], implies: ['Machine Learning'] },
  { label: 'OpenCV', any: ['opencv'], implies: ['Computer Vision'] },
  {
    label: 'Apache Spark',
    any: ['apache spark', 'pyspark'],
    listed: ['Spark'],
    resume: ['spark'],
  },
  { label: 'Hadoop', any: ['hadoop'] },
  {
    label: 'LLMs',
    any: ['large language models', 'large language model'],
    exact: ['LLM', 'LLMs'],
    resume: ['llm', 'llms'],
  },
];

export const JD_KEYWORD_LABELS: readonly string[] = SKILLS.map((s) => s.label);

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** Word bounds that treat + # as letters and "a.b" as one word. */
const BEFORE = '(?<![A-Za-z0-9_+#])(?<![A-Za-z0-9]\\.)';
const AFTER = '(?![A-Za-z0-9_+#])(?!\\.[A-Za-z0-9])';

/**
 * One alternation per alias set, longest first. Spaces in an alias also
 * match a hyphen or a line wrap. Single fixed separators only, so nothing
 * can backtrack catastrophically.
 */
function compile(
  aliases: string[] | undefined,
  flags: string,
  guard = false,
): RegExp | null {
  if (!aliases?.length) return null;
  const body = [...aliases]
    .sort((a, b) => b.length - a.length)
    .map((a) =>
      a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s-]{1,3}'),
    )
    .join('|');
  // Guarded (ambiguous) words also refuse "C-suite", "R&D", "Go-to".
  const pre = guard ? '(?<![-&])' : '';
  const post = guard ? "(?![-&'’])" : '';
  return new RegExp(`${BEFORE}${pre}(?:${body})${post}${AFTER}`, `g${flags}`);
}

const COMPILED = SKILLS.map((s) => ({
  label: s.label,
  implies: s.implies ?? [],
  unlessNext: s.unlessNext,
  jd: [compile(s.any, 'i'), compile(s.exact, '')].filter((r) => r !== null),
  listed: compile(s.listed, '', true),
  resume: [
    compile([...(s.any ?? []), ...(s.exact ?? []), ...(s.resume ?? [])], 'i'),
    compile(s.resumeExact, '', true),
  ].filter((r) => r !== null),
}));

interface Mention {
  label: string;
  start: number;
  end: number;
}

/** What may sit between two items of a skills list. */
const LIST_GAP =
  /^\s{0,3}(?:,|\/|\||&|\band\b|\bor\b|,\s{0,3}(?:and|or)\b)\s{0,3}$/i;
/** What may follow an ambiguous word for it to read as a list item. */
const ITEM_END = /^\s{0,3}(?:$|[,/|;:()]|\.(?!\w)|(?:and|or)\b)/i;

/** Skill mentions in one JD sentence. */
function mentionsIn(segment: string): Mention[] {
  const sure: Mention[] = [];
  const maybe: Mention[] = [];
  for (const skill of COMPILED) {
    const collect = (re: RegExp, into: Mention[]) => {
      for (const m of segment.matchAll(re)) {
        const end = m.index + m[0].length;
        if (skill.unlessNext?.test(segment.slice(end, end + 20))) continue;
        into.push({
          label: skill.label,
          start: m.index,
          end: m.index + m[0].length,
        });
      }
    };
    for (const re of skill.jd) collect(re, sure);
    if (skill.listed) collect(skill.listed, maybe);
  }

  // An ambiguous word counts when it sits in a list next to a counted
  // skill. One pass each way chains "Java, Go, Rust" from one clear anchor.
  const all = [
    ...sure.map((m) => ({ ...m, counted: true })),
    ...maybe.map((m) => ({
      ...m,
      counted: false,
      // A short window is enough, and keeps long lines linear.
      item: ITEM_END.test(segment.slice(m.end, m.end + 8)),
    })),
  ].sort((a, b) => a.start - b.start || a.end - b.end);
  const anchor = (order: typeof all) => {
    let previous: (typeof all)[number] | undefined;
    for (const m of order) {
      if (!m.counted && 'item' in m && m.item && previous?.counted) {
        const [left, right] =
          previous.start < m.start ? [previous, m] : [m, previous];
        const width = right.start - left.end;
        m.counted =
          width >= 0 &&
          width <= 12 &&
          LIST_GAP.test(segment.slice(left.end, right.start));
      }
      previous = m;
    }
  };
  anchor(all);
  anchor([...all].reverse());

  // "React Native" is not also "React"; "SQL Server" is not also "SQL".
  const kept: Mention[] = [];
  let longest: Mention | undefined;
  const counted = all
    .filter((m) => m.counted)
    .sort((a, b) => a.start - b.start || b.end - a.end);
  for (const m of counted) {
    const inside =
      longest !== undefined &&
      m.end <= longest.end &&
      m.end - m.start < longest.end - longest.start;
    if (!inside) kept.push(m);
    if (!longest || m.end > longest.end) longest = m;
  }
  return kept;
}

// ---------------------------------------------------------------------------
// Alternatives
// ---------------------------------------------------------------------------

/** Separates the members of an either-will-do entry; no label contains it. */
const EITHER = ' or ';
const CHAIN_GAP =
  /^\s{0,3}(?:,|\/|\||&|and\/or|and|or|,\s{0,3}(?:and\/or|and|or))\s{0,3}$/i;
const OR_GAP = /\/|\||\bor\b/i;
const AND_GAP = /(?:&|\band\b(?!\/))/i;
/** Words before a list that make its members examples or choices. */
const CHOICE_CUE =
  /\b(?:(?:one|any|either)(?:\s+or\s+more)?(?:\s+of)?|such as|like|eg|for example)\b[^,]{0,40}$/i;
/** "React or a similar framework": the list is open, so it cannot be checked. */
const OPEN_ENDED =
  /^[\s,]{0,3}(?:and\/)?(?:or|\/)\s+(?:(?:a|an|any)\s+)?(?:similar|equivalent|other|another|comparable)\b/i;

/**
 * Turn one sentence's mentions into entries. "Java, Python or Go" asks for
 * ONE of them; demanding all three would accuse the student wrongly.
 */
function entriesIn(segment: string): string[] {
  const chains: Mention[][] = [];
  let previous: Mention | undefined;
  for (const m of mentionsIn(segment)) {
    const joined =
      previous !== undefined &&
      m.start >= previous.end &&
      CHAIN_GAP.test(segment.slice(previous.end, m.start));
    if (joined) chains[chains.length - 1].push(m);
    else chains.push([m]);
    previous = m;
  }

  const entries: string[] = [];
  const add = (group: Mention[], either: boolean) => {
    const labels = [...new Set(group.map((m) => m.label))];
    if (either) entries.push(labels.join(EITHER));
    else entries.push(...labels);
  };
  for (const chain of chains) {
    const first = chain[0];
    const last = chain[chain.length - 1];
    if (OPEN_ENDED.test(segment.slice(last.end, last.end + 30))) continue;
    if (CHOICE_CUE.test(segment.slice(0, first.start))) {
      add(chain, true);
      continue;
    }
    // "Java or Python and SQL": "and" ends one choice and starts the next.
    let part: Mention[] = [first];
    let either = false;
    for (let i = 1; i < chain.length; i++) {
      const gap = segment.slice(chain[i - 1].end, chain[i].start);
      if (AND_GAP.test(gap)) {
        add(part, either);
        part = [];
        either = false;
      } else if (OR_GAP.test(gap)) {
        either = true;
      }
      part.push(chain[i]);
    }
    add(part, either);
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Required / preferred
// ---------------------------------------------------------------------------

const PREFERRED_HEADING =
  /^(?:preferred|nice[\s-]to[\s-]have|good[\s-]to[\s-]have|bonus|plus(?:es)?\b|brownie points|desirable|desired|optional)/i;
const REQUIRED_HEADING =
  /^(?:requirements?|required|must[\s-]haves?|mandatory|(?:key )?responsibilities|qualifications|(?:minimum|basic) (?:qualifications|requirements)|(?:key |technical |required )?skills|tech(?:nical)? stack|eligibility|what you(?:['’]ll| will) (?:do|need)|what we(?:['’]re| are) looking for|who you are|role|about)\b/i;
/** Company and benefits sections: what they mention is not asked for. */
const IGNORED_HEADING =
  /^(?:about\b(?!\s+(?:you\b|(?:the|this) (?:role|job|position|internship|opportunity)\b))|company (?:overview|profile|description)|our (?:clients|company|story|mission)|who we are|(?:perks|benefits)\b|what we offer|why (?:join|work))/i;
const INLINE_PREFERRED =
  /\bpreferred\b|\bpreferably\b|\bnice[\s-]to[\s-]have\b|\bgood[\s-]to[\s-]have\b|\bdesirable\b|\b(?:a|an)\s+(?:(?:big|strong|definite|huge|added)\s+)?(?:plus|bonus|advantage)\b|\bbonus points\b|\(\s?(?:plus|bonus|optional)\s?\)/i;
const NOT_WANTED =
  /\bnot\s+(?:required|needed|necessary|mandatory|expected)\b|\b(?:do not|does not|don['’]t|doesn['’]t)\s+(?:use|require|need|expect)\b|\bno\s+(?:(?:prior|previous)\s+)?(?:experience|knowledge)\b[^.;]{0,60}\b(?:required|needed|necessary|expected)\b|\bno need (?:for|to)\b/i;

type SectionKind = 'required' | 'preferred' | 'ignored';

/** A heading line, or "Heading: rest of line". */
function readHeading(line: string): { kind: SectionKind; rest: string } | null {
  const bare = line
    .replace(/^[\s#*•\-–—>_]+/, '')
    .replace(/[*_]+/g, '')
    .trim();
  const colon = bare.indexOf(':');
  const head = (colon >= 0 ? bare.slice(0, colon) : bare).trim();
  if (!head || head.length > 60 || head.split(/\s+/).length > 6) return null;
  // Without a colon only a skill-free, unpunctuated short line is a heading.
  if (colon < 0 && (/[.,;]$/.test(head) || mentionsIn(head).length > 0))
    return null;
  const rest = colon >= 0 ? bare.slice(colon + 1) : '';
  if (PREFERRED_HEADING.test(head)) return { kind: 'preferred', rest };
  if (IGNORED_HEADING.test(head)) return { kind: 'ignored', rest };
  if (REQUIRED_HEADING.test(head)) return { kind: 'required', rest };
  return null;
}

export function extractJdKeywords(jdText: string): JdKeywords {
  const required = new Set<string>();
  const preferred = new Set<string>();
  const lines = jdText.split(/\r?\n/).map((line) => {
    return { line, heading: readHeading(line) };
  });
  // A JD that labels its asks is trusted: only text under those labels counts.
  const labelled = lines.some(
    ({ heading }) => heading !== null && heading.kind !== 'ignored',
  );
  let section: SectionKind | null = null;

  for (const { line, heading } of lines) {
    if (heading) section = heading.kind;
    if (section === 'ignored' || (labelled && section === null)) continue;
    const body = heading ? heading.rest : line;

    // "e.g." must not end a sentence.
    for (const segment of body
      .replace(/\be\.g\./gi, 'eg')
      .split(/(?<=[.!?;])\s+/)) {
      if (NOT_WANTED.test(segment)) continue;
      const bucket =
        section === 'preferred' || INLINE_PREFERRED.test(segment)
          ? preferred
          : required;
      for (const entry of entriesIn(segment)) bucket.add(entry);
    }
  }

  // A choice adds nothing once one of its members is asked for by name.
  const redundant = (entry: string, named: Set<string>) =>
    entry.includes(EITHER) && entry.split(EITHER).some((l) => named.has(l));
  return {
    version: JD_KEYWORDS_VERSION,
    required: [...required].filter((e) => !redundant(e, required)),
    preferred: [...preferred].filter(
      (e) =>
        !required.has(e) && !redundant(e, required) && !redundant(e, preferred),
    ),
  };
}

// ---------------------------------------------------------------------------
// Gaps
// ---------------------------------------------------------------------------

function skillsOnResume(resumeTexts: string[]): Set<string> {
  const found = new Set<string>();
  for (const skill of COMPILED) {
    const hit = resumeTexts.some((text) =>
      skill.resume.some((re) => text.search(re) >= 0),
    );
    if (hit) found.add(skill.label);
  }
  // Implications chain (NextJS -> React -> JavaScript); a Set visits additions.
  for (const label of found) {
    for (const implied of COMPILED.find((s) => s.label === label)?.implies ??
      []) {
      found.add(implied);
    }
  }
  return found;
}

/**
 * Skills the texts mention, by the lenient resume matching above, plus what
 * they imply (P3.3 fact check).
 */
export function findSkillLabels(texts: string[]): Set<string> {
  return skillsOnResume(texts);
}

const NAMED_CAP = 10;
const FIX_DIRECTION =
  'Add only the ones you have really used to your skills or project lines; leave out any you have not.';

function gapFinding(
  missing: string[],
  kind: 'required' | 'preferred',
  severity: 'major' | 'minor',
): RoastFinding[] {
  if (missing.length === 0) return [];
  const extra = missing.length - NAMED_CAP;
  const named =
    missing.slice(0, NAMED_CAP).join(', ') +
    (extra > 0 ? ` and ${extra} more` : '');
  return [
    {
      check: 'jd.keyword_gaps',
      category: 'missing_information',
      severity,
      quote: null,
      itemRef: null,
      neutralReason: `The job description lists these as ${kind}, but they were not found on the resume: ${named}.`,
      fixDirection: FIX_DIRECTION,
    },
  ];
}

export function checkKeywordGaps(
  keywords: JdKeywords,
  resumeTexts: string[],
): RoastFinding[] {
  const have = skillsOnResume(resumeTexts);
  const missing = (list: string[]) =>
    list.filter((entry) => !entry.split(EITHER).some((l) => have.has(l)));
  return [
    ...gapFinding(missing(keywords.required), 'required', 'major'),
    ...gapFinding(missing(keywords.preferred), 'preferred', 'minor'),
  ];
}
