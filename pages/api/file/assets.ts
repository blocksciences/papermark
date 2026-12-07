import type { NextApiRequest, NextApiResponse } from "next";

import { GetObjectCommand } from "@aws-sdk/client-s3";

import { getStorageConfig } from "@/ee/features/storage/config";
import { getS3Client } from "@/lib/files/aws-client";

// Public serving route for branding/profile assets stored by
// /api/file/image-upload-local. Keys are restricted to the assets/
// prefix (unguessable nanoid names); room documents are never served
// here — they stay behind signed URLs and the view flow.

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "GET") {
    return res.status(405).end("Method Not Allowed");
  }

  const key = typeof req.query.key === "string" ? req.query.key : "";
  if (!key.startsWith("assets/") || key.includes("..")) {
    return res.status(400).json({ message: "Invalid key" });
  }

  try {
    const storage = getStorageConfig();
    const client = getS3Client();
    const object = await client.send(
      new GetObjectCommand({ Bucket: storage.bucket, Key: key }),
    );

    if (!object.Body) {
      return res.status(404).json({ message: "Not found" });
    }

    const bytes = await object.Body.transformToByteArray();
    res.setHeader(
      "Content-Type",
      object.ContentType || "application/octet-stream",
    );
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    return res.status(200).send(Buffer.from(bytes));
  } catch {
    return res.status(404).json({ message: "Not found" });
  }
}
