import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A copy of the app template's scripts/release/test/names.test.ts at 71c05b2 with the
// names added since, over this repository's copies of the module's
// files. Change it in the template first.
//
// A public repository carries copies of some of the module's files (Tide & Tumble's), so those may name no private
// repository of the estate, nor what its product is called (the round-8 and round-9 correctness reviews). The names
// are the owners' private repositories as GitHub lists them (Northglass-Labs and tomstetson, read on 2026-12-26), each
// by its own name and by its full name, and the private products' names in the estate's registry. They are kept here as
// digests, so that this list names none either.
//
// What the scan reads: the text made canonical (NFKC, then accents and other combining marks, zero-width and other
// format characters dropped, upper then lower case, and any run of characters that are not a to z or 0 to 9 one
// separator), so that case, accents, full-width letters, a soft hyphen or a zero-width space, and punctuation between
// the parts of a name change nothing.
// - A distinctive name (six or more letters and digits, not an ordinary word) is found anywhere in the text with every
//   separator removed: inside a longer word, before a possessive, split by spaces, dots, hyphens or underscores, or with
//   a suffix (`<name>-ios`, `<name>.app`, `x<name>`).
// - A name made of ordinary words, or a short one, is found only as those whole words, in that order, never inside a
//   longer word.
// - Left out, so that prose passes: 4 names that are ordinary English words ("in the meantime" must pass), 2
//   of two or three letters, 2 that a public website shares, and the template's own name, which is the module's
//   phrase for it ("the app template"). Each of these repositories is still caught by its full name, owner and all.
// What it cannot catch: a name paraphrased, translated, abbreviated or misspelt, written in another script (a Cyrillic
// letter that looks Latin), or described rather than named. The staleness check below runs wherever GitHub can be asked
// for the owners' private repositories (a session signed in as the owner); a job's own token cannot list them, so in
// CI it is skipped, saying why.
//
// To add a name: canonicalize it as above, then for a distinctive one add [its length with no separators, FNV-1a 32 of
// that, SHA-256 of that], and for an ordinary one [its number of words, FNV-1a 32 and SHA-256 of the words joined by
// one space] (`node -e` with node:crypto, as below).

/** Distinctive names, with every separator removed: [length, FNV-1a 32 in hex, SHA-256 in hex]. */
const DISTINCT: [number, string, string][] = [
  [7, "8f84e329", "ee062e14b9317d4a309ae98664b2e41bdf769fd2524dbcdaed96dcb8aea2c8da"],
  [7, "a209c559", "828c770f4c1c70b38782c91bd3e971585769ddfeca05c09c623ff7c5f4049e91"],
  [7, "badcf8b4", "88aa66e4e3ac98a6d1bb3e7d123479cc9eb4d7e48e2001f70304165837aad0f8"],
  [7, "fbd3b785", "8be0b5445fca6eb16d14c6f4eaff1cf1d1a3362ef660bfb2b66e74bf309b7e61"],
  [8, "02af9198", "bc4306ab025e27609b32b58fc06d53fd8a098153de7dcb8b05b3fc5055539ffd"],
  [8, "14d04887", "c584e904bca4b2c2c02b80f1ac6ad61928537a029c8fe076a70a7d20739c228d"],
  [8, "1bcfe918", "1d67874854e19cf99c9f14fd384ca4cbb94786176e006f486416756718dfca09"],
  [8, "32a277fc", "96874feedc3c209d13d1c2a9f49ce85cff4ce89c8e057c066bbb729be525eeb0"],
  [8, "a77a20d6", "b2e8151f983e96308c47e8aaac45913ecec4e5a568a5718aa674c21a8146f7ca"],
  [8, "a7f028c5", "3d5188f420131bb1bb24fe951b8286030b0c79324fe9505acbe87c57e2e2af3d"],
  [8, "b6690cd6", "d1309c7f0ae4b5f27801f2e81b4a05ed048e121946e51f0d57dfc3e7909e66c4"],
  [9, "13409021", "8cfee03b3160df7905534a79ab8625ea0328c4f3f78dcdb77172e1136925cc85"],
  [9, "20cc90fa", "cfc85a0fd8e5ba62b3b530d76987676860f03224e9a73df839f4cabd522746e6"],
  [9, "40e9805e", "111affcaf43d7e90d3f38e6c32617bb2bc7532d6be76333f7a6a110bf772e581"],
  [9, "4f520054", "831de6b3a220782d8caafc2f5c88343e5462a617e9bd4c47becbd0b3da1e1551"],
  [9, "836ca45a", "7fff3468b3def233dabc3196f0bf8dd35638a169c23c7cf42165b583a95df1b7"],
  [9, "9c46b6ef", "6d2ec8e7a15c734455dff0a62c17502d474332bdfbdbe718fb11f40204c40ea2"],
  [9, "ad272dee", "d549f59629db7c3397e14fbfdf1f6be3fd03cd524b3f4a201e176ff0d2420b19"],
  [10, "5edd9ef3", "6cf9e7df2b2bbc81ed27e7124488c45143d67f863f8a9d4d9d768d5e83d102d1"],
  [10, "9f9fa1a3", "f13e3de458f6947e16c0da3bd098eb8ec452429b615e377e51e00ea2cfc9d2d4"],
  [11, "5ab02c25", "9f5a62810469a88e3690e48e77cf9ec6986cad2636639e3efe2d259fea4769a1"],
  [11, "941901f2", "e1c8937b2a51a0e0a3d4a545a330c98f6da603da2ed3561c4c89d383a4624d21"],
  [11, "b2781a4e", "c655a1c07c8f331efd18e9b42d7104d75e06d8d053a24a22385ca82175b9a471"],
  [11, "e03f7862", "3e79d202504c90e63ccc939ebb819374e9ff566dc5266d91af09a3d6e18c11e8"],
  [11, "e0704a23", "f743d8f12aec5f6f8e88208d6649d7eecea893d9b7571a4b9febec18bb291c71"],
  [11, "fbd2d12f", "15013ff86acb29205190b47977c92fee59b526555e3e3df4d14184b2944f3c36"],
  [11, "ff3927ea", "d382aae4b058153cf1bc3c275733d9482025fa21752eb906d617a53065cb07b6"],
  [12, "14f21b94", "15eb73777326fec515f618dc0c11413b8bc138c9e5b5e79a866a9295a18db991"],
  [12, "342a93a9", "b87da68310ab2ef361d23fd7678732256e8fa2b4e80f4487f618661018768f1b"],
  [12, "3ebb38d8", "80df5930a5c2246630bccefd20f4586ee497ea1301b72f0dd272588994b08708"],
  [12, "aea6af46", "191d63a6488c39729ded2cd7dff5cc43abd25354ca5cf766a4950e8b35fbb639"],
  [12, "bab63e61", "80dc03eee340935ccf216868267bc58bf9d8f23be4030c8d61eda728ca58ebb1"],
  [12, "c26daca2", "39534208a71fe9241f51ca3e584d39c60c0afa2bbc18851b40a92bbb0771c91f"],
  [13, "0f62becd", "80810fc262fc0fadac40ddee6225feaba45f2ef582ddab7554c19d8b2efb24bd"],
  [13, "196df7e1", "965d7abe2f560b8a804b0d3d15993bc15895bbf192dc2bf8b29c102fc0e9541e"],
  [13, "5b209ad9", "ff70d0233cc4d443de5e1d089b61293892ecd9abe2f3001bcfecd18769f8fae5"],
  [13, "9765b7cd", "1d0b91a68ef3b0f867ad06c7157cf28a4a7379d69cbf3dfb460d6d5a4df244df"],
  [13, "a42d0127", "cdca3598b1964af0d6fb732844397fe3826bbebb5146904af02571c2e8b02cba"],
  [13, "b555cda4", "e592e3f22bab1ce1294d88d75b4ed50fa7104083aa784cb60663642d633c9faa"],
  [13, "bc61fb06", "dff1a34f0a5d4cb93e8d235cc45dbdb0dc12048ab387d5ce05deb4086f9ab15a"],
  [13, "f07a60f2", "e6b09e27fce5a022b0f5661ab4fc111edd56e21ae82eb1e2c6402bcb47edbdbd"],
  [14, "57da3df3", "41a38495e59a00d612251a915fa9b181ec21d176654f0a2ca1ed44115127ab54"],
  [14, "5c46e361", "c23275ccee5f84bc27465c0c88752eb590294ddf8f9f39c564f297f61239ce3b"],
  [14, "9944fe81", "972df9e22b35c75c85fce451e5f59b1bd81649ec5335cb6e950c890e8f280f9a"],
  [14, "d72a8f33", "00c92baba762a785b0151590fa88a5a3040920f0371e75ccba9967e423969618"],
  [15, "02c56404", "48ccd1af054137382128f7a9865999409576d209839c726efad9b61d43de69c4"],
  [15, "5e5aec10", "4c26b7af275037ac7da74dbf804fe2d0f771787055c7d662c45e7bced809ebb4"],
  [15, "ea589e9b", "bf1ea1fb314abb5b19008962cdb00e4fdf863d88669e0bd82da1f134740c8f2c"],
  [16, "97981d59", "ec958158ac76b57b0ae2d7ecdc8202f66f5f274233e4a696fab3a9ec78dde966"],
  [16, "c07e1f6b", "3d73eb47d2af267e47f6ff4da0b3b7383803122cb05a278107d7829ccea2223a"],
  [16, "e68f21df", "927248d4006ec33ab4246f0384b1b47113a3798ca0100ea1369ef827e3b755b7"],
  [17, "092af6c0", "e9e45654596998e6c58bb789c955c2ddfbe466f8ed46f57b978993d845ce4a68"],
  [17, "0a22aab7", "8109aa66570df8b149ef2939073ccf8e7feabaa04bbbae65f26d60753214a624"],
  [17, "509ea39e", "e781a1c305f0b5b806ff82188d4239b89ef59eec35e0ad29fbf2bd085a0fe340"],
  [17, "71fe677b", "1460acaf1e388f18749eaa6f13367f6826ef38959a0af2a3c6dee25e797d5720"],
  [18, "00c6f86f", "6a9c246061eaa0c0d90f0bdd188a10dd68f1a5ba1022dc6bff0836663bb74056"],
  [18, "4df3d756", "54f8e24c3821be71f7b7d078ab0e7fe982f37d68f5d1b0721ea0ca174b34d68e"],
  [18, "5a76a5e5", "428b709c90a60bc55c9ee9c435fe070df52ccfe8e51803eefa633a96cd1dbc0c"],
  [18, "71074869", "ff5326cc8cf099ed43fb005072e4974bae898d136e5cd050c79295f44c342020"],
  [18, "e4913a6b", "7d1cb1e5e61c3713f58d2770a835882972ffd4c246f7f77b0d887a1b7b3cc412"],
  [19, "199ec7b1", "36f60f11cab9a25e62240fa095313989eac37e26adf222148390f2044a6c5d22"],
  [19, "3f6a39cf", "168600d244ef7f94eeb08c677931ec787d697d7ca187415884369fa62464eef1"],
  [19, "bdb07354", "4cc1d32b60779acfc45412335d506d5a620cdc210737de9cca0c44d241ec2021"],
  [21, "698653d0", "3f8c016d61673db0150161dbb551552410ac0f351874a1db55d8852d4570aca1"],
  [21, "b83290cc", "5fb6e1a1e035ac4a8c8f140bc6f25f93eb55e273196ac50dc14b883123cacd86"],
  [22, "0f2e1cf8", "e5d09a4e1c2c8b0b5421dbcde6db198a5ca59ca6d9ea13ba4219351e3bdd088b"],
  [22, "b646c34d", "a21e9a88a540b1a048f1221e6c69be74508b829043c938fe176e0636676f2f57"],
  [22, "e8b0ad0f", "d18479f74e34a8f257a274e3066a563325a77c8ad6b36a3f926caacdb97f9059"],
  [23, "156eb677", "82bd498dfff838c6d63b503d2e0aca96a27568f8d93c9d74062f2edf14e55f0f"],
  [23, "db2aaa9e", "276489928c6809e548ad2c2dd2613db5b35473cec3aacbe9de145a3b0af439f2"],
  [24, "7304b467", "0601602c13bb35f6cc2dd7cbb1b99bf21a263bca2625c3367b6de9ff0e43422a"],
  [24, "fa50f9ef", "7764c9d19e055cb1c8cb33d7f03e2d42efdcb4bed3dea26a19a05220b0848dfe"],
  [25, "4ed12ad5", "e4b2185bcd6357d7a0278058b6a5fa516d1409f257c7f7e97e5d52369c9de18f"],
  [26, "813dcc21", "021eb1ae8f413b47ec835ebaeeaa4d54df941836932fb0ad7d6c3baf3697b391"],
  [27, "edbc8726", "a8df33e35eb0f277aa2471df1da0026ea0985210865d1bcfcf94ec72303cfac6"],
  [29, "3aff5426", "89728499a7f60f2bcc8c434b1ee7f57e98822c1d778824e0b24fe00194be9313"],
  [31, "27fd48fb", "9ac93704218d635212373a4a39ce6d9c3aa186ef6bcae1263f3bc4257e491511"],
];

/** Names made of ordinary words, or short: [number of words, FNV-1a 32 in hex, SHA-256 in hex] of the words joined by one space. */
const WORDS: [number, string, string][] = [
  [1, "01c3f7ff", "ca83b625c27075d900993fbe8df471049abb6fdfe17386a5fe00f4226b9a311f"],
  [1, "2ff2468b", "3b9ed2b611ede667758d6755f7388b5379cb3eced3747f9abffe3211455d79e8"],
  [1, "b53676ca", "5f8e3d037d4f9a95b3299e972a48792e78db8fd7ef58b95bacbfc2bab8a903a6"],
  [1, "b5546f18", "35159d31ae3ca0332edc13224820c03556012067784f4f96b7f20fa669a04e37"],
  [1, "d64469bd", "cf2238c77b1f2486f015d400523e4ecb455299fcf363ce68c250cae94f4945eb"],
  [1, "f4468af6", "c5924fae93560d14aac075b10d3439131ad462e5fa6ef949ba4d24de4d63b4d2"],
  [1, "f74493d9", "8cb4f59ec0a106c1d525712a2a5f6bb513c61cd030a46e7ee540b47f91d473f1"],
  [2, "08398395", "3260a9068db51962a1e61241c2e0e7eaee5d0dad623290992d44b6d6588f0ab0"],
  [2, "0848d8b0", "255b5eac96ac039e6c5d1590db2073dd303bfc2cb9b065d1dcdf5bd825e75331"],
  [2, "0b36ec2b", "bc400a3f6762be1fc7db7b64385b825e89b92d6a9592dd2a1a19d07a695d056f"],
  [2, "2a435bc5", "faa98518ee428296b322290587b69a35c786ded9dbd450613a00cc5391896eb5"],
  [2, "49222d76", "0a02740edfdaab1bb40b926d51dd6aaa0b92f3cbfe77633fdbfe95af8edf6d73"],
  [2, "677f20b1", "b8de3987e7ef13823fa126e46fac70349e0321f9c2a6f7bbfac03929928e5ae1"],
  [2, "6d72b9a9", "08fcf00abeba87664c7f3c3d4d05351a7816e0a31a7f95e6c8b6c266407982aa"],
  [2, "7906bb0e", "e4887a9e8de1bbeb0c4b4ad99810d4d2e60530284b63a89209f87c289c9f3df0"],
  [2, "870f669a", "a4593b5e01fe2f9a5dd336bbff597a70db009eb0f934487877807fc9340e4cd1"],
  [2, "9deabe2e", "2ab8308f8e980fd56e4481186936ac67d563fc914e8987c8f63289f87f2e27e3"],
  [2, "aa7f1868", "a0fb3ae3b951c959f1c1fa2113b5c432002b518fcd3b3284794fe78699894b9e"],
  [2, "bb6f08c0", "82df1677b8a53dc02c15de0f1115cf9b73a3871e50a59a3da9736c4256433f53"],
  [2, "c2854e91", "93fa90481f202dc87e0a56514002304d57b3b48799f14701e410e83b83d95c04"],
  [2, "c3934ae7", "a22824d50c5fabcf277cf46767df0ab99ad7f682bf3c095fab49c85479c72407"],
  [2, "cfd7c869", "785768578e0d5b8a029308665604a6dfa9006fd1001615035169f479437ee2db"],
  [2, "f4934986", "358648a353051a7d29ce7ed489e6b07a2351b3d77e1443ac51ead9a4c4575cbf"],
  [2, "ff45eba1", "6e2c16bd7d32cf64607e4db3d823787741d9f04e5b99d80414cf9794e57c0277"],
  [3, "1ff5a82e", "12c117b451db7ded58ee7139273b9c333d334df1e55a84e0ec2a162808821cb9"],
];

/** The names left out, by the SHA-256 of their canonical words, for the staleness check. */
const LEFT_OUT = new Set([
  "114135a77fd0d4603bb3ab28f1a42f6089709899208fb3d63c60b8db119fd016",
  "208a97abd4d8ce165297a295cb2852ba39dd04d75aeae232124cd298ca98899b",
  "43b48b3f661348bc84c9ea2c0d1b2c5b471df0257dd0f91c8807d53cdcf318a3",
  "4fb62348858c2f6fbd6db27fa4c11edd8559119869d1034e2bd3390fd92b1a04",
  "5aae5e7a4b39a87f6f814d6a5d7ee36429fa3d2c3ad80c3ed4c9bb5f5e43e684",
  "9be28bbe03fa7c43e9a5bbe249a45b9e4f42d88d0a058baec698aa131653087c",
  "a1c509df21cec49af6685ab8e3dbad60dfcb037cc0ab3b0b52c612f2ae6ecca4",
  "a92c36e66a25ee99ff862faa8e87987be6c7cd13c3ee661c400a45b0f1e3b132",
  "b3fa55f98fcfcaf6a15a7c4eb7cdd1b593693d3fef2fb7aec3b6768fd7c6a4ce",
]);

/** The scan's own test names, one of each kind: no repository's. */
const CANARY = { distinct: "privatenamecanary", words: "quiet canary" };

/** This repository's copies of the module's files, from its root. */
const PUBLIC_COPIES = ["scripts/lib/workflows.mjs", "scripts/workflow-pins.mjs", "scripts/lib/commands.mjs", "test/scripts/workflow-rules.test.ts", "test/scripts/command-rules.test.ts", "test/scripts/name-rules.test.ts"];

/** The folder those paths are in. */
const BASE = new URL("../../", import.meta.url);

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** FNV-1a 32 of ASCII text, in hex: a quick first test before SHA-256. */
function fnv(text: string) {
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** The text as the scan reads it: words of a to z and 0 to 9, each separated by one space. */
function canonical(text: string) {
  return text
    .normalize("NFKC")
    .normalize("NFD")
    .replace(/[\p{M}\p{Cf}]/gu, "")
    .toUpperCase()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Each listed name in the text, as the scan found it (distinctive names joined, ordinary ones as words), sorted. */
function privateNames(text: string) {
  const words = canonical(text);
  const joined = words.replace(/ /g, "");
  const found = new Set<string>();
  // Length, then FNV-1a 32 as a number, to SHA-256: every window of each listed length is tested, quickly first.
  const byLength = new Map<number, Map<number, string>>();
  for (const [length, quick, digest] of DISTINCT) {
    byLength.set(length, (byLength.get(length) ?? new Map<number, string>()).set(Number.parseInt(quick, 16), digest));
  }
  const longest = Math.max(...byLength.keys());
  for (let start = 0; start < joined.length; start += 1) {
    let hash = 0x811c9dc5;
    for (let end = start; end < joined.length && end - start < longest; end += 1) {
      hash = Math.imul(hash ^ joined.charCodeAt(end), 0x01000193) >>> 0;
      const digest = byLength.get(end - start + 1)?.get(hash);
      if (digest !== undefined && sha256(joined.slice(start, end + 1)) === digest) {
        found.add(joined.slice(start, end + 1));
      }
    }
  }
  const tokens = words === "" ? [] : words.split(" ");
  const phrases = new Map<string, string>(WORDS.map(([count, quick, digest]) => [`${count} ${quick}`, digest]));
  const most = Math.max(...WORDS.map(([count]) => count));
  for (let start = 0; start < tokens.length; start += 1) {
    for (let count = 1; count <= most && start + count <= tokens.length; count += 1) {
      const phrase = tokens.slice(start, start + count).join(" ");
      const digest = phrases.get(`${count} ${fnv(phrase)}`);
      if (digest !== undefined && sha256(phrase) === digest) {
        found.add(phrase);
      }
    }
  }
  return [...found].sort();
}

/** Each owner's private repositories, as GitHub lists them to this session, or null when it cannot. */
function privateRepositories(owner: string) {
  const run = spawnSync("gh", ["repo", "list", owner, "--visibility", "private", "--limit", "1000", "--json", "name", "--jq", ".[].name"], {
    encoding: "utf8",
    timeout: 60_000,
  });
  const names = run.status === 0 ? run.stdout.split("\n").filter(Boolean) : [];
  return names.length > 0 ? names : null;
}

describe("the module's files a public repository carries name no private repository (round 9)", () => {
  it("finds a distinctive name in any case, form or company, and an ordinary one only as whole words", () => {
    const { distinct, words } = CANARY;
    for (const text of [
      "Private-Name-Canary's first run",
      "a/b:PRIVATE_NAME.CANARY",
      "xprivatenamecanary-ios and privatenamecanary.app",
      "Prıvate Name Canary",
      "pri\u200bvate na\u00adme canary",
      "pri\u0301vate name canary",
      "ｐｒｉｖａｔｅ ｎａｍｅ canary",
    ]) {
      expect(privateNames(text), text).toEqual([distinct]);
    }
    expect(privateNames("No private name here: actions/checkout, the app template, Tide & Tumble.")).toEqual([]);
    expect(privateNames("It is quiet. Canary is a bird, and a quiet-canary is two words.")).toEqual([words]);
    // Ordinary words only as whole words: inside another word, or with a word between, they are not the name.
    expect(privateNames("quietcanary, a quiet little canary, unquiet canaryish")).toEqual([]);
    // An ordinary English word left out of the list passes in prose.
    expect(privateNames("Wait in the meantime; ops and cos are short.")).toEqual([]);
  });

  it.each(PUBLIC_COPIES)("names none in %s", (file) => {
    const named = privateNames(readFileSync(new URL(file, BASE), "utf8")).filter((name) => name !== CANARY.distinct && name !== CANARY.words);
    expect(named, file).toEqual([]);
  });

  // Recomputed from GitHub wherever it can be asked for the owners' private repositories; a job's own token cannot.
  const owners = ["Northglass-Labs", "tomstetson"];
  const listed = owners.map((owner) => [owner, privateRepositories(owner)] as const);
  const canAsk = listed.every(([, names]) => names !== null);
  it.skipIf(!canAsk)("holds every private repository the owners have: by its full name, and by its own or a reason it is left out", () => {
    for (const [owner, names] of listed) {
      for (const name of names ?? []) {
        expect(privateNames(`${owner}/${name}`), `${owner}/${name}: its full name`).not.toEqual([]);
        if (privateNames(name).length === 0) {
          expect(LEFT_OUT.has(sha256(canonical(name))), `${owner}/${name}: neither listed nor left out with a reason`).toBe(true);
        }
      }
    }
  }, 120_000);
});
