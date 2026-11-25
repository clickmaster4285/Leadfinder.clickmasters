import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Router } from "express";
import { Template } from "../models/Template.js";
import { isAdmin } from "../services/access.js";

/** Members can't create, change or delete WhatsApp templates: the admin controls the format. */
function adminForWhatsApp(req, res, channel) {
  if (channel === "whatsapp" && !isAdmin(req.user)) {
    res.status(403).json({ error: "Only an admin can change WhatsApp message formats." });
    return false;
  }
  return true;
}
import { MERGE_FIELDS, unknownFields } from "../services/email.js";
import { IMAGE_DIR, IMAGE_FILE_RE, IMAGE_URL_PREFIX, isBlankBody, isHtmlBody, sanitizeHtml } from "../services/emailHtml.js";

const IMAGE_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Rich bodies are stored without scripts or event handlers. */
const cleanBody = (body) => (isHtmlBody(body) ? sanitizeHtml(body) : String(body));

export const templatesRouter = Router();

function validate(body) {
  const errors = {};
  if (!String(body.name ?? "").trim()) errors.name = "Give the template a name.";
  if (body.channel !== "whatsapp" && !String(body.subject ?? "").trim()) errors.subject = "Enter a subject line.";
  if (isBlankBody(body.body)) errors.body = body.channel === "whatsapp" ? "Write the WhatsApp message." : "Write the email body.";
  const unknown = unknownFields(body.subject, body.body);
  if (unknown.length) errors.body = `Unknown merge field${unknown.length > 1 ? "s" : ""}: ${unknown.map((f) => `{{${f}}}`).join(", ")}`;
  return errors;
}

templatesRouter.get("/", async (_req, res) => {
  res.json(await Template.find().sort({ updatedAt: -1 }));
});

templatesRouter.get("/fields", (_req, res) => {
  res.json(MERGE_FIELDS);
});

// Images for the email editor, sent as a data URL: { dataUrl: "data:image/png;base64,…" }.
templatesRouter.post("/images", async (req, res) => {
  const match = String(req.body?.dataUrl ?? "").match(/^data:([\w/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/);
  const ext = match && IMAGE_TYPES[match[1].toLowerCase()];
  if (!ext) return res.status(400).json({ error: "Choose a PNG, JPG, GIF or WebP image." });
  const data = Buffer.from(match[2], "base64");
  if (!data.length) return res.status(400).json({ error: "The image is empty." });
  if (data.length > MAX_IMAGE_BYTES) return res.status(413).json({ error: "Images must be 5 MB or smaller." });
  // Named by content, so the same picture uploaded twice is stored once.
  const file = `${crypto.createHash("sha1").update(data).digest("hex")}.${ext}`;
  await fs.mkdir(IMAGE_DIR, { recursive: true });
  await fs.writeFile(path.join(IMAGE_DIR, file), data);
  res.status(201).json({ url: IMAGE_URL_PREFIX + file });
});

templatesRouter.get("/images/:file", async (req, res) => {
  const file = String(req.params.file);
  if (!IMAGE_FILE_RE.test(file)) return res.status(404).json({ error: "Image not found" });
  res.set("Cache-Control", "private, max-age=31536000, immutable");
  res.sendFile(path.join(IMAGE_DIR, file), (err) => {
    if (err && !res.headersSent) res.status(404).json({ error: "Image not found" });
  });
});

templatesRouter.post("/", async (req, res) => {
  const body = req.body ?? {};
  if (!adminForWhatsApp(req, res, body.channel)) return;
  const errors = validate(body);
  if (Object.keys(errors).length) return res.status(400).json({ error: "Invalid template", errors });
  const template = await Template.create({
    name: String(body.name).trim(),
    channel: body.channel === "whatsapp" ? "whatsapp" : "email",
    subject: body.channel === "whatsapp" ? "" : String(body.subject ?? "").trim(),
    body: cleanBody(body.body),
  });
  res.status(201).json(template);
});

templatesRouter.put("/:id", async (req, res) => {
  const template = await Template.findById(req.params.id);
  if (!template) return res.status(404).json({ error: "Template not found" });
  if (!adminForWhatsApp(req, res, template.channel)) return;
  const body = { ...template.toObject(), ...req.body };
  const errors = validate(body);
  if (Object.keys(errors).length) return res.status(400).json({ error: "Invalid template", errors });
  template.set({
    name: String(body.name).trim(),
    subject: template.channel === "whatsapp" ? "" : String(body.subject ?? "").trim(),
    body: cleanBody(body.body),
  });
  await template.save();
  res.json(template);
});

templatesRouter.delete("/:id", async (req, res) => {
  const template = await Template.findById(req.params.id);
  if (!template) return res.status(404).json({ error: "Template not found" });
  if (!adminForWhatsApp(req, res, template.channel)) return;
  await template.deleteOne();
  res.status(204).end();
});
