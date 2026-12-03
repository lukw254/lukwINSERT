const express = require('express');
const axios = require('axios');

const app = express();
app.use(express.json());
app.use(express.static('public'));

// === ONLY EDIT THESE 3 LINES ===
const PORT = 3000;
const ONSHAPE_ACCESS_KEY = 'on_Bdci9U4zuNKLV0yn8lY2G';
const ONSHAPE_SECRET_KEY = 'FQsEGAXUNzGnPFEfnmqiwD9q7VpMp0TrB4b0nn6LM4NAQ3TF';
const FOLDER_ID = '5f88a6d55490380ab9171379';
// ===============================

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

// Helper function to recursively scan a folder and all subfolders inside it
async function scanFolderRecursive(folderId, folderPath = '') {
  const folderRes = await onshape.get(`/api/v6/globaltreenodes/folder/${folderId}`);
  const items = folderRes.data.items || [];
  let libraryItems = [];

  for (const item of items) {
    if (item.resourceType === 'folder') {
      const nextPath = folderPath ? `${folderPath} / ${item.name}` : item.name;
      const subItems = await scanFolderRecursive(item.id, nextPath);
      libraryItems = libraryItems.concat(subItems);
    } else if (item.resourceType === 'document') {
      try {
        const verRes = await onshape.get(`/api/v6/documents/d/${item.id}/versions`);
        const versions = verRes.data;
        if (!versions || versions.length === 0) continue;

        const latestVersion = versions[versions.length - 1];
        const elRes = await onshape.get(`/api/v6/documents/d/${item.id}/v/${latestVersion.id}/elements`);

        for (const el of elRes.data) {
          if (el.elementType === 'PARTSTUDIO' || el.elementType === 'ASSEMBLY') {
            libraryItems.push({
              folderName: folderPath || 'Main Folder',
              docName: item.name,
              elementName: el.name,
              documentId: item.id,
              versionId: latestVersion.id,
              elementId: el.id,
              isAssembly: el.elementType === 'ASSEMBLY'
            });
          }
        }
      } catch (docErr) {
        console.warn(`Skipped document ${item.name}:`, docErr.response?.data?.message || docErr.message);
      }
    }
  }

  return libraryItems;
}

// 1. Scan the Onshape Folder (including all subfolders)
app.get('/api/library', async (req, res) => {
  try {
    const libraryItems = await scanFolderRecursive(FOLDER_ID);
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
    console.log('Raw Config Params:', JSON.stringify(rawParams, null, 2));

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

  console.log('Insert Request Received:', req.body);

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
    console.log('Insert Success!');
    res.json({ success: true, data: response.data });
  } catch (err) {
    console.error('Insert Error:', err.response?.data || err.message);
    res.status(500).json({ error: err.response?.data?.message || 'Failed to insert item' });
  }
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
