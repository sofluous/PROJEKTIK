(function initProjektikProjectionSession() {
  const SESSION_PREFIX = "projektik.projection.session.v1.";

  function getSessionKey(projectId) {
    return `${SESSION_PREFIX}${projectId || "unknown"}`;
  }

  function writeSnapshot(projectId, snapshot) {
    if (!projectId) {
      return;
    }
    localStorage.setItem(getSessionKey(projectId), JSON.stringify(snapshot));
  }

  function readSnapshot(projectId) {
    if (!projectId) {
      return null;
    }
    return readValue(getSessionKey(projectId));
  }

  function readValue(key) {
    try {
      return JSON.parse(localStorage.getItem(key));
    } catch (error) {
      return null;
    }
  }

  function getConnectionKey(projectId) {
    return `${getSessionKey(projectId)}.connection`;
  }

  function renewConnection(projectId, owner) {
    // Background tabs can be throttled. Normal departures clear this lease immediately.
    localStorage.setItem(getConnectionKey(projectId), JSON.stringify({
      owner,
      expiresAt: Date.now() + 90_000
    }));
  }

  function disconnect(projectId, owner) {
    const key = getConnectionKey(projectId);
    if (readValue(key)?.owner === owner) {
      localStorage.removeItem(key);
    }
  }

  function isConnected(projectId) {
    return Boolean(projectId && readValue(getConnectionKey(projectId))?.expiresAt > Date.now());
  }

  window.ProjektikProjectionSession = {
    SESSION_PREFIX,
    getSessionKey,
    writeSnapshot,
    readSnapshot,
    getConnectionKey,
    renewConnection,
    disconnect,
    isConnected
  };
}());
