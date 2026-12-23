import type { ReactNode } from "react";

export function Alert({ children }: { children: ReactNode }) {
  return <p role="alert" className="mb-4 rounded-md bg-red-100 px-3 py-2 text-red-900">{children}</p>;
}
