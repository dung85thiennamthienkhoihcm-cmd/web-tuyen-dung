import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./style.css";

const show = () => createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
// Lần mở đầu tải lại trang một lần để bật chế độ nhiều nhân; không bật được thì vẫn dùng bình thường.
if (!crossOriginIsolated && "serviceWorker" in navigator && import.meta.env.PROD && !sessionStorage.getItem("da-thu-nhieu-nhan")) {
  sessionStorage.setItem("da-thu-nhieu-nhan", "1");
  Promise.race([navigator.serviceWorker.register("./sw.js").then(() => navigator.serviceWorker.ready), new Promise((r) => setTimeout(r, 5000))])
    .then(() => location.reload(), show);
} else show();
// Xin giữ lại bộ nghe đã tải, để máy không tự xóa khi gần hết chỗ.
navigator.storage?.persist?.().catch(() => {});
