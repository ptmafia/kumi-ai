import { FileArchive, FileCode, FileImage, FileSpreadsheet, FileText, File as FileIcon, type LucideProps } from "lucide-react";

/** 附件类型图标：表格、压缩包、代码、图片、文档，其余用通用文件图标 */
export function AttachmentIcon({ name, mimeType, ...props }: { name: string; mimeType: string } & LucideProps) {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  const m = mimeType.toLowerCase();
  if (m.startsWith("image/")) return <FileImage {...props} />;
  if (/sheet|excel|csv/.test(m) || ["xlsx", "xls", "csv", "tsv", "numbers"].includes(ext)) return <FileSpreadsheet {...props} />;
  if (/zip|tar|gzip|compressed|rar|7z/.test(m) || ["zip", "tar", "gz", "tgz", "rar", "7z"].includes(ext)) return <FileArchive {...props} />;
  if (/json|javascript|typescript|xml|x-sh|x-python/.test(m) || ["js", "ts", "tsx", "jsx", "py", "json", "sh", "go", "rs", "java", "html", "css", "sql", "ipynb"].includes(ext))
    return <FileCode {...props} />;
  if (m.startsWith("text/") || /pdf|word|document|presentation|powerpoint/.test(m) || ["pdf", "doc", "docx", "ppt", "pptx", "md", "txt"].includes(ext)) return <FileText {...props} />;
  return <FileIcon {...props} />;
}
