'use client';

import { useState } from 'react';

import { useTrackAnalytics } from '../analytics/AnalyticsProvider.js';
import { AnalyticsEvents } from '../analytics/events.js';
import { useFilePreviewTurnId, useOptionalFilePreview } from '../filePreview/FilePreviewContext.js';
import { projectArchive, projectFolder } from '../filePreview/projectFiles.js';
import { parseSessionOutput } from '../filePreview/sessionOutput.js';
import { useSlot } from '../theme/SlotsProvider.js';
import { filenameFromPath, triggerBrowserDownload } from '../utils/triggerBrowserDownload.js';
import { useToasterOptional } from './ToasterContainer.js';

export function SessionOutputContainer({ source, id }: { source: string; id: string }) {
  const OutputCard = useSlot('SessionOutputCard');
  const preview = useOptionalFilePreview();
  const turnId = useFilePreviewTurnId();
  const track = useTrackAnalytics();
  const toaster = useToasterOptional();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const output = parseSessionOutput(source);
  if (output == null) {
    return (
      <p className="my-2 text-sm text-text-secondary">
        Kneel couldn’t read the generated output. Ask the agent to regenerate it.
      </p>
    );
  }
  if (preview == null || turnId == null) return null;
  const isProject = output.kind === 'project';
  const name = isProject ? output.name : filenameFromPath(output.file.path);

  const open = () => {
    track(isProject ? AnalyticsEvents.FilePreview.PROJECT_OPENED : AnalyticsEvents.FilePreview.RESPONSE_FILE_OPENED);
    if (output.kind === 'file') {
      preview.open({
        name,
        turnId,
        path: `${id}/${output.file.path}`,
        load: () => Promise.resolve(new Blob([output.file.content])),
        staticHtml: true,
      });
      return;
    }
    const cacheKey = `${turnId}:${id}`;
    const folder = projectFolder({ project: output, cacheKey });
    preview.open({
      name,
      turnId,
      path: id,
      folder,
      load: () => folder.loadFile(folder.entryPoint),
      projectPreview: async () => {
        const { buildProjectPreview } = await import('../filePreview/projectPreview.js');
        return buildProjectPreview(output);
      },
    });
  };

  const download = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      if (output.kind === 'project') {
        const filename = name.replace(/[^\w.-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '') || 'project';
        triggerBrowserDownload(await projectArchive(output), `${filename}-project.zip`);
      } else {
        triggerBrowserDownload(new Blob([output.file.content]), name);
      }
      track(AnalyticsEvents.FilePreview.RESPONSE_OUTPUT_DOWNLOADED);
    } catch (error) {
      setFailed(true);
      toaster?.showError(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <OutputCard
        name={name}
        description={
          output.kind === 'project'
            ? `Browser project · ${output.files.length} ${output.files.length === 1 ? 'file' : 'files'} · Saved with session`
            : 'Downloadable file · Saved with session'
        }
        isProject={isProject}
        busy={busy}
        onPreview={open}
        onDownload={download}
      />
      {failed && toaster == null ? (
        <p role="alert" className="text-sm text-text-secondary">
          Download failed. Try again.
        </p>
      ) : null}
    </>
  );
}
