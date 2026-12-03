import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A copy of the app template's scripts/release/test/names.test.ts at b420070, over this repository's copies of the module's
// files. Change it in the template first.
//
// A public repository carries copies of some of the module's files (Tide & Tumble's), so those may name no private
// repository of the estate, nor what its product is called (the round-8 correctness review). The names are kept here
// as the SHA-256 of each in lower case, words separated by one space, so that this list names none either: a private
// repository or product, and the canary below that shows the scan finds a name. A private repository named for a
// public website (northglass.io, tomstetson.com) is left off: the site may be named. To add one, read the estate's project
// registry for which repositories are private, and add
// `node -e 'console.log(require("node:crypto").createHash("sha256").update("<name in lower case>").digest("hex"))'`.
const PRIVATE = new Set([
  "0244887db373673099fb490c7064f6f52a74765d245298d071af63704e1c0443",
  "0917935e55628f844cac630d39a74b1f0a15f2c838b5ad6e1c9dd803847e196a",
  "0a49973d110e1c7a005df6aad9f85cb8e3661487761027164c8b6b28c78e84a0",
  "0eb61a433f01ed186e6dfaff7a4f7612fac1b282ced707be08aae27f2f735c9a",
  "111affcaf43d7e90d3f38e6c32617bb2bc7532d6be76333f7a6a110bf772e581",
  "141767aed64b54f02eecebe033588c8e12d55b6b78fd29291692f261628afaae",
  "191d63a6488c39729ded2cd7dff5cc43abd25354ca5cf766a4950e8b35fbb639",
  "1d1364c1b893ca0f65613916ce2c15b79b6b4a89f421ac95731e354f09ceb3b1",
  "1d67874854e19cf99c9f14fd384ca4cbb94786176e006f486416756718dfca09",
  "20f132621393a4128bf21ea2a080aa3c0af01a1e33ed6b8dee99e2d079be1254",
  "23bcef1d819a17d834b02e8fc9d34032439eb6fec386d46b02408bdcc7803e13",
  "256f997453505cf25cb227f03413a7133ac8eb2a33ba1c1a526569f67323f9a9",
  "35159d31ae3ca0332edc13224820c03556012067784f4f96b7f20fa669a04e37",
  "35f08e1bcc2196ab06b57c1e10493501e27d517483ba8cae55814d6fac44c786",
  "3b9ed2b611ede667758d6755f7388b5379cb3eced3747f9abffe3211455d79e8",
  "3c487ab491289227f9b342db25b06a2e7d164426df86d1c5893bf5e32fe59eec",
  "3d0aa9fd1534e41ad31df7f6772d83b3c0da158828cc3f84283d7a52836c2d62",
  "416ef928122e20a6dc0522050435210da4beb73ef39cbc4aed7f66652207ec70",
  "41a38495e59a00d612251a915fa9b181ec21d176654f0a2ca1ed44115127ab54",
  "4c4acdc61e08380525de7e254fcf68dd3a6f867befa44b063568de5e81814372",
  "4e111f776915dae0b0f1739d2418d56704e3a392a31282b77bede7f926e6ba3f",
  "540f95046b715707a642ad7d8347cb5405df100c90f7e19c7cc93dcfa6ed332c",
  "581d514d57a977fe96371ffb7044e34fb493acfc5a375f92704e301ec518dc80",
  "58a4df081341549bfd515bdd536151a718972e7d5a78c7c9ea10eb9f0bc05ee4",
  "5f8e3d037d4f9a95b3299e972a48792e78db8fd7ef58b95bacbfc2bab8a903a6",
  "5fce474facbcb79e307bf8cdbd0b29c19372fbc8b9e780d5b99220b2e7e3586b",
  "6afe48d4042528713dd287793f1cdb45603bbb3c8521ae1ea7522807b7976af3",
  "72e6605687a99f27778e04634a6651625e9bb842954d1b331117e7b71d9de63a",
  "778986ce0ff12d54d6b3d5663f2d7db0b078c8062b16099933da4db07bea2cb8",
  "7e55cba60691afc6f86349987961737fc4a407fda7875a5ecb42c36a0eb27cc8",
  "7fff3468b3def233dabc3196f0bf8dd35638a169c23c7cf42165b583a95df1b7",
  "80df5930a5c2246630bccefd20f4586ee497ea1301b72f0dd272588994b08708",
  "828c770f4c1c70b38782c91bd3e971585769ddfeca05c09c623ff7c5f4049e91",
  "8be0b5445fca6eb16d14c6f4eaff1cf1d1a3362ef660bfb2b66e74bf309b7e61",
  "8cb4f59ec0a106c1d525712a2a5f6bb513c61cd030a46e7ee540b47f91d473f1",
  "8cfee03b3160df7905534a79ab8625ea0328c4f3f78dcdb77172e1136925cc85",
  "927248d4006ec33ab4246f0384b1b47113a3798ca0100ea1369ef827e3b755b7",
  "9347d52e07190659b0575998d90b48c464d169b107b586653e1f184d4c60ee3f",
  "9557a18c3980ee7c4957b2ef7295d128b752bb3402aa953b2f8b39558f34e870",
  "9b5716602cd109a4ebbeb8bb4c64323be25413ebb6f989629f0ec0c73e80c0c2",
  "9e586b90c3143562f980924993e2b96a011350a6ac9a7cafc8817bbfb94f013c",
  "9f5a62810469a88e3690e48e77cf9ec6986cad2636639e3efe2d259fea4769a1",
  "a79d13c6fd6e7806c1c4dbdf2a62ea94a1ca086260e7e3210edb56cdc75e68e7",
  "ab9c40c285c7b741be58c85ac72679b7cbe3c2c924bb3c623e2754043c0626c9",
  "ae2fd50598bb3916ddb0497bda7f18abd31841d42314e599eb7495026f038e63",
  "afd4d825ba71907f78574d80a2689310c914b359cf1bfc14f7a4625ca2afffb9",
  "b2e8151f983e96308c47e8aaac45913ecec4e5a568a5718aa674c21a8146f7ca",
  "b93ab1e7bd4024be6e2784ee9c80d2ba8e3765df9f8e97eafc03181f60f84be9",
  "b9d653d8e02cf8c901630e61cf5763b82c2ae92a88c7c17ea8aabd75893ece4f",
  "bb0edaee5dea3b3370d921b41239d04d4c45359d2307d5617cee8d21232c3342",
  "bc4306ab025e27609b32b58fc06d53fd8a098153de7dcb8b05b3fc5055539ffd",
  "bd8112526def9113fddb954f982e852db44281652a384db760495539dc236c1e",
  "c584e904bca4b2c2c02b80f1ac6ad61928537a029c8fe076a70a7d20739c228d",
  "c5bb9ef9d9653e7eed96f350c1e227dea912deee0693716c615da0253c1e2475",
  "c655a1c07c8f331efd18e9b42d7104d75e06d8d053a24a22385ca82175b9a471",
  "cdca3598b1964af0d6fb732844397fe3826bbebb5146904af02571c2e8b02cba",
  "cfc85a0fd8e5ba62b3b530d76987676860f03224e9a73df839f4cabd522746e6",
  "d0eab333b3d02188a0335d8725cf7da1b63254193e4cdd9887922bf85bcaf901",
  "d549f59629db7c3397e14fbfdf1f6be3fd03cd524b3f4a201e176ff0d2420b19",
  "d61bb93f323ecff6893846e5c5e3ceae0c6551735c4a9b6eb39c6cf3fe71fd5e",
  "e00cb715882c41529d36bd112e0d7206e22de72c9ee4222581cd82e12c19d300",
  "e2cdb88af7d4442c0bd5638a54e712127eec8067f8735849367742698dfaa8de",
  "e41042ae54ee949ef1aefa9a4dcff9d530b5c83fd8b73cda6f9424be1b221fb1",
  "ed6e467dc3099379fb9b6b669d8da7dd48e12711590b8387240c475f274700f5",
  "ee062e14b9317d4a309ae98664b2e41bdf769fd2524dbcdaed96dcb8aea2c8da",
  "f7dc3347b9e37c5ecc6ab37986e32502017df689e1dd115836ed206685319db1",
  "f92e88a38fc7ef8711814917d65a5f8e6ff1ad7fe93e9a21b30ec670a1096e9e",
  "fd6c186f5a006cd47736de16890aa6718ce2f13168eadaa8ec795882267c3c5e",
  "fde9d87baa353d8d76650a86be4e322cd4cd7fac89bb52f16887805b13290b0a",
  "ff75fa5a5149411c97f89be8abb21b42333290547de75792e22e4f8d9d0ee3ad",
]);

/** This repository's copies of the module's files, from its root. */
const PUBLIC_COPIES = ["scripts/lib/workflows.mjs", "scripts/workflow-pins.mjs", "scripts/lib/commands.mjs", "test/scripts/workflow-rules.test.ts", "test/scripts/command-rules.test.ts", "test/scripts/name-rules.test.ts"];

/** The one name on the list that is no repository's: the scan's own test writes it. */
const CANARY = "private-name-canary";

/** The folder those paths are in. */
const BASE = new URL("../../", import.meta.url);

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * Each run of one to four words of `text`, in lower case and joined by one space, whose SHA-256 is on the list: a word
 * is a run of letters, digits, dots and hyphens, with none at its ends (so `Private-Name-Canary's.` is the word
 * `private-name-canary`).
 */
function privateNames(text: string) {
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9.-]+/)
    .map((word) => word.replace(/^[.-]+|[.-]+$/g, ""))
    .filter(Boolean);
  const found = new Set<string>();
  for (let start = 0; start < words.length; start += 1) {
    for (let length = 1; length <= 4 && start + length <= words.length; length += 1) {
      const phrase = words.slice(start, start + length).join(" ");
      if (PRIVATE.has(sha256(phrase))) {
        found.add(phrase);
      }
    }
  }
  return [...found].sort();
}

describe("the module's files a public repository carries name no private repository (round 9)", () => {
  it("finds a name on the list in any case, before a possessive, at a sentence's end, and over words", () => {
    expect(privateNames("No private name here: actions/checkout, the app template, Tide & Tumble.")).toEqual([]);
    expect(privateNames("Private-Name-Canary's first run, and private-name-canary.")).toEqual([CANARY]);
    expect(privateNames("a/b:PRIVATE-NAME-CANARY")).toEqual([CANARY]);
  });

  it.each(PUBLIC_COPIES)("names none in %s", (file) => {
    expect(privateNames(readFileSync(new URL(file, BASE), "utf8")).filter((name) => name !== CANARY), file).toEqual([]);
  });
});
