import ffmpeg from "fluent-ffmpeg";
import { createReadStream, createWriteStream } from "fs";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import type { ReadableStream } from "stream/web";

import { ONE_HOUR } from "@/lib/constants";
import { getFile } from "@/lib/files/get-file";
import { streamFileServer } from "@/lib/files/stream-file-server";
import prisma from "@/lib/prisma";
import { probeVideo, type VideoMetadata } from "@/lib/video/probe";
import type { VideoProcessingMode } from "@/lib/video/processing-plan";

const MAX_OPTIMIZATION_FILE_SIZE = BigInt(500 * 1024 * 1024);

// The upload path segment is minted by putFileInS3 before the Document row
// exists, so it is not Document.id. The optimized file must reuse it to stay
// under the same `teamId/docId/` prefix as the original.
function storageDocId(key: string): string {
  const docId = key.split("/")[1];
  if (!docId) {
    throw new Error(`Cannot derive storage docId from key ${key}`);
  }
  return docId;
}

/**
 * In-process video processing for self-hosted deployments.
 *
 * Upstream Neura runs video probe/optimization through a Trigger.dev
 * task (lib/trigger/optimize-video-files.ts). Trigger Cloud executors
 * cannot reach a self-hosted deployment's private Postgres/S3, and this
 * deployment runs no Trigger worker, so the awaited dispatch in the
 * upload path threw and every video upload failed. This function does
 * the same work — same probe, same `length` write, same optimization
 * transcode and version update — directly in the app process. Enable
 * per call site with LOCAL_CONVERSION=1.
 *
 * Nothing in here may throw: the document row and the stored file
 * already exist by the time this runs, so any failure (missing
 * ffprobe/ffmpeg, unprobeable file, failed transcode) is logged and
 * the original file stays stored and servable.
 */
export async function processVideoLocal(payload: {
  documentVersionId: string;
  mode: VideoProcessingMode;
}): Promise<void> {
  const { documentVersionId, mode } = payload;
  const tag = `[process-video-local ${documentVersionId}]`;

  try {
    const version = await prisma.documentVersion.findUnique({
      where: { id: documentVersionId },
      select: {
        id: true,
        file: true,
        storageType: true,
        fileSize: true,
        length: true,
        document: {
          select: {
            teamId: true,
          },
        },
      },
    });

    if (!version) {
      console.error(`${tag} document version not found, skipping`);
      return;
    }

    const signedUrl = await getFile({
      data: version.file,
      type: version.storageType,
      expiresIn: ONE_HOUR,
    });

    if (!signedUrl) {
      console.error(`${tag} failed to retrieve signed URL`);
      return;
    }

    let metadata: VideoMetadata;
    try {
      metadata = await probeVideo(signedUrl);
    } catch (error) {
      console.error(`${tag} probe failed; keeping original file`, error);
      return;
    }

    if (!Number.isFinite(metadata.duration) || metadata.duration <= 0) {
      console.error(
        `${tag} invalid video duration ${metadata.duration}; keeping original file`,
      );
      return;
    }

    // Same write as the Trigger task: fill `length` only when unset.
    await prisma.documentVersion.updateMany({
      where: {
        id: documentVersionId,
        OR: [{ length: null }, { length: { lte: 0 } }],
      },
      data: { length: metadata.duration },
    });

    if (mode === "probe") {
      console.info(
        `${tag} probed: duration=${metadata.duration}s ${metadata.width}x${metadata.height}`,
      );
      return;
    }

    // mode === "optimize": best-effort transcode, as in the Trigger task.
    // Any failure leaves the original file in place and servable.
    if (
      version.fileSize !== null &&
      version.fileSize > MAX_OPTIMIZATION_FILE_SIZE
    ) {
      console.info(
        `${tag} skipping optimization, file too large (${version.fileSize.toString()} bytes)`,
      );
      return;
    }

    const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "video_"));
    try {
      const inputPath = path.join(tempDirectory, "input.mp4");
      const outputPath = path.join(tempDirectory, "output.mp4");
      const response = await fetch(signedUrl);
      if (!response.body) {
        throw new Error("Failed to fetch video stream");
      }

      await pipeline(
        Readable.fromWeb(response.body as ReadableStream),
        createWriteStream(inputPath),
      );

      const keyframeInterval = Math.round(metadata.fps * 2);
      const bitrate = "6000k";
      const maxBitrate = parseInt(bitrate.replace("k", "")) * 2;
      const scaleFilter = metadata.width > 1920 ? "-vf scale=1920:-2" : null;

      await new Promise<void>((resolve, reject) => {
        ffmpeg(inputPath)
          .inputOptions(["-y"])
          .outputOptions([
            ...(scaleFilter ? [scaleFilter] : []),
            "-c:v libx264",
            "-profile:v high",
            "-level:v 4.1",
            "-c:a aac",
            "-ar 48000",
            "-b:a 128k",
            `-b:v ${bitrate}`,
            `-maxrate ${maxBitrate}k`,
            `-bufsize ${maxBitrate}k`,
            "-preset medium",
            `-g ${keyframeInterval}`,
            `-keyint_min ${keyframeInterval}`,
            "-sc_threshold 0",
            "-movflags +faststart",
          ])
          .output(outputPath)
          .on("error", (err) => reject(err))
          .on("end", () => resolve())
          .run();
      });

      const fileStream = createReadStream(outputPath);
      const { data } = await streamFileServer({
        file: {
          name: "optimized.mp4",
          type: "video/mp4",
          stream: fileStream,
        },
        teamId: version.document.teamId,
        docId: storageDocId(version.file),
      });

      if (!data) {
        throw new Error("Upload failed: No file path returned");
      }

      await prisma.documentVersion.update({
        where: { id: documentVersionId },
        data: { file: data },
      });

      console.info(`${tag} optimized: duration=${metadata.duration}s`);
    } catch (error) {
      console.error(
        `${tag} optimization failed; keeping original file`,
        error,
      );
    } finally {
      await fs.rm(tempDirectory, { recursive: true, force: true });
    }
  } catch (error) {
    console.error(`${tag} processing failed`, error);
  }
}
