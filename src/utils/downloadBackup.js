/** File download with an exact file name. */
function downloadNamedFile(content, mimeType, fileName) {
  const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  try {
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/** File download shared by JSON backups and readable conversation transcripts. */
function downloadFile(content, mimeType, prefix, extension) {
  downloadNamedFile(content, mimeType, `${prefix}-${new Date().toISOString().replace(/[:.]/g, '-')}.${extension}`);
}

export function downloadBackupFile(backup, prefix = 'wenzhixuan-backup') {
  downloadFile(JSON.stringify(backup, null, 2), 'application/json', prefix, 'json');
}

export function downloadConversationText(text) {
  downloadFile(text, 'text/plain', 'wenzhixuan-conversation', 'txt');
}

/** 复盘的 HTML 副本：文件名用会话标题（见 `reviewFileName`）。 */
export function downloadReviewHtml(html, fileName) {
  downloadNamedFile(html, 'text/html', fileName);
}
