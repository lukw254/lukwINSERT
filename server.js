const express = require('express');
const axios = require('axios');

const app = express();
app.use(express.json());
app.use(express.static('public'));

// === READ FROM VERCEL ENVIRONMENT VARIABLES ===
const PORT = process.env.PORT || 3000;
const ONSHAPE_ACCESS_KEY = process.env.on_Bdci9U4zuNKLV0yn8lY2G;
const ONSHAPE_SECRET_KEY = process.env.FQsEGAXUNzGnPFEfnmqiwD9q7VpMp0TrB4b0nn6LM4NAQ3TF;
const FOLDER_ID = process.env.5f88a6d55490380ab9171379;
// ==============================================

const apiHost = 'https://cad.' + 'onshape.com';
const authHeader = 'Basic ' + Buffer.from(
  `${ONSHAPE_ACCESS_KEY}:${ONSHAPE_SECRET_KEY}`
).toString('base64');

const onshape = axios.create({
  baseURL: apiHost,
  headers: {
    Authorization: authHeader,
    'Content-Type': 'application/json'
  }
});

// Cache storage so repeated loads are instant while serverless instance is warm
let cachedLibrary = null;
let lastScanTime = 0;
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

// Helper function to scan a folder and all subfolders IN PARALLEL
async function scanFolderParallel(folderId, folderPath = '') {
  const folderRes = await onshape.get(`/api/v6/globaltreenodes/folder/${folderId}`);
  const items = folderRes.data.items || [];

  const results = await Promise.all(
    items.map(async (item) => {
      if (item.resourceType === 'folder') {
        const nextPath = folderPath ? `${folderPath} / ${item.name}` : item.name;
        return scanFolderParallel(item.id, nextPath);
      }

      if (item.resourceType === 'document') {
        try {
          const verRes = await onshape.get(`/api/v6/documents/d/${item.id}/versions`);
          const versions = verRes.data;
          if (!versions || versions.length === 0) return [];

          const latestVersion = versions[versions.length - 1];
          const elRes = await onshape.get(`/api/v6/documents/d/${item.id}/v/${latestVersion.id}/elements`);

          return elRes.data
            .filter(el => el.elementType === 'PARTSTUDIO' || el.elementType === 'ASSEMBLY')
            .map(el => ({
              folderName: folderPath || 'Main Folder',
              docName: item.name,
              elementName: el.name,
              documentId: item.id,
              versionId: latestVersion.id,
              elementId: el.id,
              isAssembly: el.elementType === 'ASSEMBLY'
            }));
        } catch (docErr) {
          console.warn(`Skipped document ${item.name}:`, docErr.response?.data?.message || docErr.message);
          return [];
        }
      }

      return [];
    })
  );

  return results.flat();
}

// 1. Scan the Onshape Folder (including all subfolders)
app.get('/api/library', async (req, res) => {
  const forceRefresh = req.query.refresh === 'true';
  const isCacheValid = cachedLibrary && (Date.now() - lastScanTime < CACHE_TTL_MS);

  if (!forceRefresh && isCacheValid) {
    return res.json(cachedLibrary);
  }

  try {
    const libraryItems = await scanFolderParallel(FOLDER_ID);
    cachedLibrary = libraryItems;
    lastScanTime = Date.now();
    res.json(libraryItems);
  } catch (err) {
    console.error('Folder Scan Error:', err.response?.data || err.message);
    res.status(500).json({ error: err.response?.data?.message || 'Failed to read folder' });
  }
});

// 2. Fetch live Configuration options for a selected part/assembly
app.get('/api/config', async (req, res) => {
  const { documentId, versionId, elementId } = req.query;

  try {
    const configRes = await onshape.get(
      `/api/v6/elements/d/${documentId}/v/${versionId}/e/${elementId}/configuration`
    );

    const rawParams = configRes.data.configurationParameters || [];

    const params = rawParams.map(p => {
      const msg = p.message || p;
      const type = p.typeName || p.btType || '';

      if (type.includes('Enum')) {
        return {
          type: 'enum',
          id: msg.parameterId,
          name: msg.parameterName,
          defaultValue: msg.defaultValue,
          options: (msg.options || []).map(o => {
            const opt = o.message || o;
            return { id: opt.option, name: opt.optionName };
          })
        };
      }
      if (type.includes('Quantity')) {
        const range = msg.rangeAndDefault?.message || msg.rangeAndDefault || {};
        return {
          type: 'quantity',
          id: msg.parameterId,
          name: msg.parameterName,
          units: range.units || 'in',
          defaultValue: range.defaultValue ?? 1
        };
      }
      if (type.includes('Boolean')) {
        return {
          type: 'boolean',
          id: msg.parameterId,
          name: msg.parameterName,
          defaultValue: Boolean(msg.defaultValue)
        };
      }
      if (type.includes('String')) {
        return {
          type: 'string',
          id: msg.parameterId,
          name: msg.parameterName,
          defaultValue: msg.defaultValue || ''
        };
      }
      return null;
    }).filter(Boolean);

    res.json(params);
  } catch (err) {
    console.error('Config Error:', err.response?.data || err.message);
    res.json([]);
  }
});

// 3. Insert the selected (and configured) Part or Assembly into the active Assembly
app.post('/api/insert-part', async (req, res) => {
  const {
    targetDocumentId,
    targetWorkspaceId,
    targetElementId,
    sourceDocumentId,
    sourceVersionId,
    sourceElementId,
    isAssembly,
    configuration
  } = req.body;

  try {
    const url = `/api/v6/assemblies/d/${targetDocumentId}/w/${targetWorkspaceId}/e/${targetElementId}/instances`;

    const payload = {
      documentId: sourceDocumentId,
      versionId: sourceVersionId,
      elementId: sourceElementId,
      isAssembly: Boolean(isAssembly)
    };

    if (!isAssembly) {
      payload.isWholePartStudio = true;
    }

    if (configuration) {
      payload.configuration = configuration;
    }

    const response = await onshape.post(url, payload);
    res.json({ success: true, data: response.data });
  } catch (err) {
    console.error('Insert Error:', err.response?.data || err.message);
    res.status(500).json({ error: err.response?.data?.message || 'Failed to insert item' });
  }
});

// Only bind to a port when running locally; Vercel uses module.exports
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
  });
}

module.exports = app;

