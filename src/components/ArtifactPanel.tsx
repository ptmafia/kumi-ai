import { useState } from "react";
import { X, Download, Save, Code, Eye } from "lucide-react";
import { Button } from "./common";
import { withCsp } from "@/lib/artifact";

/**
 * artifact 的查看面板：盖在对话区上方，不新增第四栏——实测 1440 宽下对话区只剩
 * 924px，再切一刀会挤到不可用，覆盖层在窄屏上也成立。
 */
export default function ArtifactPanel({
  title,
  content,
  onClose,
  onSave,
}: {
  title: string;
  content: string;
  onClose: () => void;
  onSave?: () => void;
}) {
  const [showSource, setShowSource] = useState(false);
  const download = () => {
    const url = URL.createObjectURL(
      new Blob([content], { type: "text/html;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = title.replace(/[^\w一-龥-]+/g, "_") + ".html";
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="artifact-panel">
      <header className="artifact-panel-head">
        <strong>{title}</strong>
        <span className="artifact-panel-kind">HTML</span>
        <div className="artifact-panel-actions">
          <Button
            variant="ghost"
            size="icon"
            aria-label={showSource ? "看预览" : "看源码"}
            onClick={() => setShowSource((v) => !v)}
          >
            {showSource ? <Eye size={16} /> : <Code size={16} />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label="下载"
            onClick={download}
          >
            <Download size={16} />
          </Button>
          {onSave && (
            <Button variant="secondary" onClick={onSave}>
              <Save size={15} />
              保存到资产库
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            aria-label="关闭"
            onClick={onClose}
          >
            <X size={16} />
          </Button>
        </div>
      </header>
      {showSource ? (
        <pre className="artifact-source">{content}</pre>
      ) : (
        // sandbox 只给 allow-scripts：绝不能同时给 allow-same-origin，否则
        // iframe 内的脚本可以移除自己的 sandbox 属性，隔离形同虚设。
        <iframe
          className="artifact-frame"
          sandbox="allow-scripts"
          srcDoc={withCsp(content)}
          title={title}
        />
      )}
    </div>
  );
}
