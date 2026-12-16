const IO = (() => {
  const STORAGE_KEY = 'uml-mindmap-autosave';

  function validate(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('文件内容不是有效的 JSON 对象');
    }
    if (!Array.isArray(data.nodes)) throw new Error('缺少 nodes 数组');
    if (!Array.isArray(data.edges)) throw new Error('缺少 edges 数组');
    if (data.format && data.format !== 'uml-mindmap') {
      throw new Error('不支持的文件格式：' + data.format);
    }
    const ids = new Set();
    const VALID_TYPES = ['topic', 'branch', 'class', 'comment'];
    for (const n of data.nodes) {
      if (!n || !n.id) throw new Error('存在缺少 id 的节点');
      if (ids.has(n.id)) throw new Error('节点 id 重复：' + n.id);
      ids.add(n.id);
      if (n.type && VALID_TYPES.indexOf(n.type) < 0) {
        throw new Error('未知节点类型：' + n.type);
      }
    }
    for (const e of data.edges) {
      if (!e || !e.from || !e.to) throw new Error('存在缺少端点的连线');
      if (!ids.has(e.from.node)) throw new Error('连线引用了不存在的节点：' + e.from.node);
      if (!ids.has(e.to.node)) throw new Error('连线引用了不存在的节点：' + e.to.node);
    }
    return true;
  }

  function exportJSON() {
    const data = Store.serialize();
    const text = JSON.stringify(data, null, 2);
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safe = (data.meta.title || 'diagram').replace(/[\\/:*?"<>|]/g, '_');
    a.href = url;
    a.download = safe + '.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function importFromFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const text = String(reader.result);
          let data;
          try {
            data = JSON.parse(text);
          } catch (err) {
            throw new Error('JSON 解析失败：' + err.message);
          }
          validate(data);
          Store.load(data);
          resolve(data);
        } catch (err) {
          reject(err);
        }
      };
      reader.onerror = () => reject(new Error('文件读取失败'));
      reader.readAsText(file, 'utf-8');
    });
  }

  function saveAutosave() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(Store.serialize()));
      return true;
    } catch (err) {
      return false;
    }
  }

  function loadAutosave() {
    try {
      const text = localStorage.getItem(STORAGE_KEY);
      if (!text) return null;
      const data = JSON.parse(text);
      validate(data);
      return data;
    } catch (err) {
      return null;
    }
  }

  function clearAutosave() {
    try { localStorage.removeItem(STORAGE_KEY); } catch (err) { /* ignore */ }
  }

  return { validate, exportJSON, importFromFile, saveAutosave, loadAutosave, clearAutosave };
})();