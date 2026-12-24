import { defineConfig } from "vite";

export default defineConfig({
  base: "./", // đặt trang ở thư mục con nào cũng chạy
  // Chỉ chạy bằng CPU nên dùng bản không kèm WebGPU: 14 MB thay vì 27 MB.
  resolve: { alias: { "onnxruntime-web/webgpu": "onnxruntime-web/wasm" } },
  build: { target: "safari16.4" },
  worker: { format: "es" },
});
