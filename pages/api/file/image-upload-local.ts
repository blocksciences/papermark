import type { NextApiRequest, NextApiResponse } from "next";

import { PutObjectCommand } from "@aws-sdk/client-s3";
import { nanoid } from "nanoid";
import { getServerSession } from "next-auth/next";

import { getStorageConfig } from "@/ee/features/storage/config";
import { getS3Client } from "@/lib/files/aws-client";

import { authOptions } from "../auth/[...nextauth]";

// Self-hosted replacement for the Vercel Blob image upload used by
// branding/profile assets (lib/utils uploadImage). Upstream issues
// Vercel Blob client tokens from /api/file/image-upload, which cannot
// work without a Vercel Blob store. Here the file is posted raw to
// this route (query: ?type=profile|assets&name=<filename>), stored in
// the deployment's own S3 bucket under assets/, and served back
// through /api/file/assets.

export const config = {
  api: { bodyParser: false },
};

const uploadConfig = {
  profile: {
    allowedContentTypes: ["image/png", "image/jpg", "image/jpeg"],
    maximumSizeInBytes: 2 * 1024 * 1024,
  },
  assets: {
    allowedContentTypes: [
      "image/png",
      "image/jpeg",
      "image/jpg",
      "image/svg+xml",
      "image/x-icon",
      "image/ico",
    ],
    maximumSizeInBytes: 5 * 1024 * 1024,
  },
} as const;

function readBody(req: NextApiRequest): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "POST") {
    return res.status(405).json({ message: "Method not allowed" });
  }

  const session = await getServerSession(req, res, authOptions);
  if (!session) {
    return res.status(401).json({ message: "Unauthorized" });
  }

  const type = req.query.type === "profile" ? "profile" : "assets";
  const rules = uploadConfig[type];
  const contentType = (req.headers["content-type"] || "").split(";")[0].trim();

  if (!rules.allowedContentTypes.includes(contentType as never)) {
    return res.status(400).json({ message: "Unsupported image type" });
  }

  const body = await readBody(req);
  if (body.length === 0 || body.length > rules.maximumSizeInBytes) {
    return res.status(400).json({ message: "Invalid file size" });
  }

  const rawName = typeof req.query.name === "string" ? req.query.name : "image";
  const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-80);
  const key = `assets/${type}/${nanoid()}-${safeName}`;

  const storage = getStorageConfig();
  const client = getS3Client();
  await client.send(
    new PutObjectCommand({
      Bucket: storage.bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
    }),
  );

  const url = `${process.env.NEXT_PUBLIC_BASE_URL}/api/file/assets?key=${encodeURIComponent(key)}`;
  return res.status(200).json({ url, key });
}
