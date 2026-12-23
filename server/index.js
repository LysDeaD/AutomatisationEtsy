import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import apiRouter from "./routes/api.js";

const app = express();
const port = process.env.PORT || 3000;
app.set("trust proxy", 1);
const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

app.use(express.json({ limit: "9mb", verify: (req, _res, buffer) => {
  if (req.originalUrl.split("?")[0] === "/api/etsy/webhook") req.rawBody = Buffer.from(buffer);
} }));
app.use(express.urlencoded({ extended: true }));
app.use("/api", apiRouter);
app.use("/css", express.static(path.join(projectDir, "css")));
app.use("/js", express.static(path.join(projectDir, "js")));
app.use("/images", express.static(path.join(projectDir, "images")));
app.get("/health", (_req, res) => res.status(200).json({ ok: true }));
app.get("/", (_req, res) => res.sendFile(path.join(projectDir, "index.html")));

app.listen(port, "0.0.0.0", () => {
  console.log(`Server listening on port ${port}`);
});


