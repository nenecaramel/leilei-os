import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { NativeLiveMacAttachmentMaterializer } from "../src/domains/bridge/mac/native-live-mac-attachment-materializer.js";
import { prepareNativeLiveMacMessageImages } from "../src/domains/bridge/mac/native-live-mac-message-images.js";

const attachment = (localPath: string, mimeType: string, kind: "image" | "file" = "image") => ({
  attachmentId: localPath, filename: "a", mimeType, sizeBytes: 1, sha256: "0".repeat(64), kind, localPath,
});

async function folder(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "leilei-message-images-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("only pictures go into the message, and one that cannot be copied stays a listed file", async (t) => {
  const root = await folder(t);
  const files = [
    attachment(join(root, "photo"), "image/heic"),
    attachment(join(root, "broken"), "image/jpeg"),
    attachment(join(root, "drawing"), "image/svg+xml"),
    attachment(join(root, "notes"), "text/plain", "file"),
    attachment(join(root, "screen"), "image/png"),
  ];
  const resize = async ({ from, to, mimeType }: { from: string; to: string; mimeType: string }) => {
    if (from.endsWith("broken")) throw new Error("not an image");
    await writeFile(to, mimeType);
  };
  const images = await prepareNativeLiveMacMessageImages(files, resize);
  assert.deepEqual(images, [
    { attachmentId: files[0]!.localPath, mimeType: "image/jpeg", data: Buffer.from("image/jpeg").toString("base64") },
    { attachmentId: files[4]!.localPath, mimeType: "image/png", data: Buffer.from("image/png").toString("base64") },
  ]);
  assert.deepEqual(await readdir(root), [], "no copies are left behind");

  const materializer = new NativeLiveMacAttachmentMaterializer({ async createAttachmentDownloadSlot() { throw new Error("unused"); } });
  const prompt = materializer.appendPrompt("look", files, images);
  assert.deepEqual(prompt.match(/shown_as_image: \d/gu), ["shown_as_image: 1", "shown_as_image: 2"]);
  assert.ok(prompt.indexOf("shown_as_image: 2") > prompt.indexOf('"' + files[4]!.localPath), "the number belongs to its own file");
  assert.doesNotMatch(materializer.appendPrompt("look", files), /shown_as_image/u);
});

test("a picture too large as PNG is sent as JPEG, and a message never outgrows a request", async (t) => {
  const root = await folder(t);
  const large = await prepareNativeLiveMacMessageImages([attachment(join(root, "large"), "image/png")],
    async ({ to, mimeType }) => writeFile(to, Buffer.alloc(mimeType === "image/png" ? 4_000_000 : 10)));
  assert.deepEqual(large.map((image) => image.mimeType), ["image/jpeg"]);
  const many = await prepareNativeLiveMacMessageImages(
    Array.from({ length: 8 }, (_, index) => attachment(join(root, String(index)), "image/jpeg")),
    async ({ to }) => writeFile(to, Buffer.alloc(3_000_000)));
  assert.equal(many.length, 5);
});

test("macOS makes the copy upright and at most 2000 pixels a side", { skip: process.platform !== "darwin" }, async (t) => {
  const root = await folder(t);
  const original = join(root, "photo.jpg"), measured = join(root, "copy.jpg");
  // 3000 x 1000 pixels whose tag says: turn a quarter, as an upright iPhone photo.
  const made = spawnSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", `
    ObjC.import('ImageIO'); ObjC.import('CoreGraphics');
    function run([path]) {
      const context = $.CGBitmapContextCreate(null, 3000, 1000, 8, 0, $.CGColorSpaceCreateDeviceRGB(), $.kCGImageAlphaNoneSkipLast);
      const out = $.CGImageDestinationCreateWithURL($.NSURL.fileURLWithPath(path), $('public.jpeg'), 1, null);
      $.CGImageDestinationAddImage(out, $.CGBitmapContextCreateImage(context), null);
      if (!$.CGImageDestinationFinalize(out)) throw new Error('not written');
    }`, original], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  const plain = await readFile(original);
  const orientation = Buffer.from("ffe1002245786966000049492a000800000001001201030001000000060000000000" + "0000", "hex");
  await writeFile(original, Buffer.concat([plain.subarray(0, 2), orientation, plain.subarray(2)]));
  const [image] = await prepareNativeLiveMacMessageImages([attachment(original, "image/jpeg")]);
  assert.ok(image);
  await writeFile(measured, Buffer.from(image.data, "base64"));
  const size = spawnSync("/usr/bin/sips", ["-g", "pixelWidth", "-g", "pixelHeight", measured], { encoding: "utf8" }).stdout;
  assert.deepEqual(size.match(/\d+$/gmu)?.map(Number), [667, 2000]);
  assert.deepEqual(await prepareNativeLiveMacMessageImages([attachment(join(root, "missing.jpg"), "image/jpeg")]), []);
});
