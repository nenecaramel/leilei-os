import { execFile } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import type { NativeLiveMacMaterializedAttachment } from "./native-live-mac-attachment-materializer.js";

export type NativeLiveMacMessageImage = {
  attachmentId: string;
  mimeType: "image/jpeg" | "image/png";
  /** Base64, ready to be an image block of the user message. */
  data: string;
};

/** Writes an upright copy of `from` whose longest side is at most `maxSide`. */
export type NativeLiveMacImageResizer = (input: {
  from: string;
  to: string;
  mimeType: NativeLiveMacMessageImage["mimeType"];
  maxSide: number;
}) => Promise<void>;

// Claude accepts 2000 px a side when a request holds many images, and earlier
// pictures of the chat count too. One image may be 5 MB as base64.
const MAX_SIDE = 2000;
const MAX_IMAGE_BYTES = 3_700_000;
const MAX_MESSAGE_BYTES = 15_000_000;

const COPY_TYPES: Record<string, NativeLiveMacMessageImage["mimeType"]> = {
  "image/jpeg": "image/jpeg",
  "image/heic": "image/jpeg",
  "image/heif": "image/jpeg",
  "image/png": "image/png",
  "image/webp": "image/png",
  "image/gif": "image/png",
};

/** Copies of the owner's pictures that go into the message itself. A picture
 * that cannot be copied is left out: its original file is still listed. */
export async function prepareNativeLiveMacMessageImages(
  attachments: readonly NativeLiveMacMaterializedAttachment[],
  resize: NativeLiveMacImageResizer = resizeWithMacOS,
): Promise<NativeLiveMacMessageImage[]> {
  const copies = await Promise.all(attachments.map(async (attachment) => {
    const preferred = attachment.kind === "image"
      ? COPY_TYPES[attachment.mimeType.toLowerCase()] : undefined;
    if (!preferred) return null;
    for (const mimeType of new Set([preferred, "image/jpeg" as const])) {
      const to = `${attachment.localPath}.message-copy`;
      try {
        await resize({ from: attachment.localPath, to, mimeType, maxSide: MAX_SIDE });
        const bytes = await readFile(to);
        if (bytes.length > 0 && bytes.length <= MAX_IMAGE_BYTES) return { attachment, mimeType, bytes };
      } catch {
        return null;
      } finally {
        await rm(to, { force: true });
      }
    }
    return null;
  }));
  let total = 0;
  return copies.flatMap((copy) => {
    if (!copy || total + copy.bytes.length > MAX_MESSAGE_BYTES) return [];
    total += copy.bytes.length;
    return [{
      attachmentId: copy.attachment.attachmentId,
      mimeType: copy.mimeType,
      data: copy.bytes.toString("base64"),
    }];
  });
}

// ImageIO turns the photo upright (iPhone photos store their rotation apart
// from the pixels, which Claude ignores), reads HEIC and drops the location.
const RESIZE_SCRIPT = `
ObjC.import('Foundation'); ObjC.import('ImageIO'); ObjC.import('CoreGraphics');
function run([from, to, type, side]) {
  const source = $.CGImageSourceCreateWithURL($.NSURL.fileURLWithPath(from), null);
  const image = $.CGImageSourceCreateThumbnailAtIndex(source, 0, $({
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceThumbnailMaxPixelSize: Number(side),
  }));
  const copy = $.CGImageDestinationCreateWithURL($.NSURL.fileURLWithPath(to), $(type), 1, null);
  $.CGImageDestinationAddImage(copy, image, $({ kCGImageDestinationLossyCompressionQuality: 0.85 }));
  if (!$.CGImageDestinationFinalize(copy)) throw new Error('not an image');
}`;

function resizeWithMacOS(input: Parameters<NativeLiveMacImageResizer>[0]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("/usr/bin/osascript", [
      "-l", "JavaScript", "-e", RESIZE_SCRIPT,
      input.from, input.to,
      input.mimeType === "image/png" ? "public.png" : "public.jpeg",
      String(input.maxSide),
    ], { timeout: 10_000 }, (error) => error ? reject(error) : resolve());
  });
}
