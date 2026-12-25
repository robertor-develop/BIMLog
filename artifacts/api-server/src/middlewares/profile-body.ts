import express, { type RequestHandler } from "express";

const parse = express.json({ limit: "8mb", type: ["application/json", "application/*+json", "text/plain"] });
const maximumPhoto = 5 * 1024 * 1024;

// Mounted only after authentication on PATCH /users/me. Allow base64 overhead.
export const parseProfileBody: RequestHandler = (req, res, next) => {
  parse(req, res, (err?: { type?: string }) => {
    if (err && err.type !== "entity.too.large") {
      if (err.type === "entity.parse.failed") {
        res.status(400).json({ code: "INVALID_PROFILE_JSON", error: "Invalid profile data." });
        return;
      }
      return next(err);
    }
    const avatar = req.body?.avatarUrl;
    const comma = typeof avatar === "string" ? avatar.indexOf(",") : -1;
    if (err || (comma > 0 && avatar.startsWith("data:") &&
        Buffer.byteLength(avatar.slice(comma + 1), "base64") > maximumPhoto)) {
      res.status(413).json({ code: "PROFILE_IMAGE_TOO_LARGE", error: "Choose a photo up to 5 MB." });
      return;
    }
    next();
  });
};

export const uploadLimitError: express.ErrorRequestHandler = (err, _req, res, next) => {
  if (err?.type === "entity.too.large") {
    res.status(413).json({ code: "PAYLOAD_TOO_LARGE", error: "Request exceeds the upload limit for this operation." });
  } else next(err);
};
