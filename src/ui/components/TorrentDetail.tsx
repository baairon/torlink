import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Box, Text, measureElement, useInput, type DOMElement } from "ink";
import { getSource } from "../../sources/registry";
import { plainDescription } from "../../sources/description";
import { LINK_KEY, type TorrentResult } from "../../sources/types";
import { cleanText, formatBytes, formatRelative, stripControl } from "../../util/format";
import { COLOR, ICON, sourceStyle } from "../theme";
import { Rule } from "./Rule";

function DetailRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <Box>
      <Box width={9} flexShrink={0}>
        <Text dimColor>{label}</Text>
      </Box>
      <Box flexGrow={1} minWidth={0}>{value}</Box>
    </Box>
  );
}

export function TorrentDetail({ r, width, height }: { r: TorrentResult; width: number; height: number }) {
  const source = getSource(r.source);
  const initial = plainDescription(r.description);
  const [description, setDescription] = useState(initial);
  const [loading, setLoading] = useState(!initial && !!source.getDescription && !!r.descriptionId);
  const [failed, setFailed] = useState(false);
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const body = useRef<DOMElement>(null);
  const viewport = Math.max(1, height - 2);
  const maxOffset = Math.max(0, total - viewport);
  const scroll = Math.min(offset, maxOffset);

  useEffect(() => {
    setDescription(initial);
    setOffset(0);
    setFailed(false);
    if (initial || !source.getDescription || !r.descriptionId) {
      setLoading(false);
      return;
    }
    const ctrl = new AbortController();
    const signal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(15_000)]);
    setLoading(true);
    void source.getDescription(r, { signal }).then((text) => {
      if (!ctrl.signal.aborted) setDescription(plainDescription(text));
    }).catch(() => {
      if (!ctrl.signal.aborted) setFailed(true);
    }).finally(() => {
      if (!ctrl.signal.aborted) setLoading(false);
    });
    return () => ctrl.abort();
  }, [r, source, initial]);

  useLayoutEffect(() => {
    if (body.current) setTotal(measureElement(body.current).height);
  }, [description, loading, failed, width, height]);

  useInput((input, key) => {
    if (key.upArrow || input === "k") setOffset(Math.max(0, scroll - 1));
    else if (key.downArrow || input === "j") setOffset(Math.min(maxOffset, scroll + 1));
    else if (key.pageUp) setOffset(Math.max(0, scroll - viewport));
    else if (key.pageDown) setOffset(Math.min(maxOffset, scroll + viewport));
  });

  const ss = sourceStyle(r.source);
  const date = formatRelative(r.added);
  const health =
    r.seeders || r.leechers ? (
      <Text>
        <Text color={r.seeders > 0 ? COLOR.good : undefined} bold={r.seeders > 0}>
          {r.seeders}
        </Text>
        <Text dimColor>{` seeders ${ICON.dot} ${r.leechers} leechers`}</Text>
      </Text>
    ) : (
      <Text dimColor>unknown</Text>
    );
  return (
    <Box flexDirection="column" height={height}>
      <Box height={viewport} flexDirection="column" flexShrink={0} overflow="hidden">
        <Box ref={body} flexDirection="column" width={width} flexShrink={0} marginTop={-scroll}>
          <Box>
            <Box flexGrow={1} minWidth={0}>
              <Text bold color={COLOR.text} wrap="truncate-end">
                {cleanText(r.name)}
              </Text>
            </Box>
            <Box flexShrink={0} marginLeft={2}>
              <Text color={ss.color} bold>
                {ss.tag}
              </Text>
            </Box>
          </Box>
          <Rule width={width} />
          <Box marginTop={1} flexDirection="column">
            <DetailRow
              label="Size"
              value={
                r.sizeBytes > 0 ? (
                  <Text color={COLOR.text}>{formatBytes(r.sizeBytes)}</Text>
                ) : (
                  <Text dimColor>unknown</Text>
                )
              }
            />
            <DetailRow label="Health" value={health} />
            {r.numFiles ? (
              <DetailRow label="Files" value={<Text dimColor>{String(r.numFiles)}</Text>} />
            ) : null}
            {date ? <DetailRow label="Added" value={<Text dimColor>{date}</Text>} /> : null}
            {/* A row that attaches its .torrent file is added through it. Until that
                file is read it may have no info hash and no magnet; the file's
                address is never shown, it can hold a key. */}
            <DetailRow
              label="Hash"
              value={
                r.infoHash.startsWith(LINK_KEY) ? (
                  <Text dimColor>known once added</Text>
                ) : (
                  <Text color={COLOR.alt} dimColor wrap="truncate-end">
                    {stripControl(r.infoHash)}
                  </Text>
                )
              }
            />
            <DetailRow
              label="Magnet"
              value={
                !r.magnet ? (
                  <Text dimColor>none, added through its torrent file</Text>
                ) : (
                  <Text color={COLOR.alt} dimColor wrap="truncate-end">
                    {stripControl(r.magnet)}
                  </Text>
                )
              }
            />
          </Box>
          <Box marginTop={1} flexDirection="column">
            <Text bold color={COLOR.accent}>DESCRIPTION</Text>
            <Text color={COLOR.text}>
              {description || (loading ? "Loading description…" : failed ? "Could not load description." : "No description available from this source.")}
            </Text>
          </Box>
        </Box>
      </Box>
      <Box marginTop={1} flexShrink={0}>
        <Text color={COLOR.accent} bold>
          d
        </Text>
        <Text color={COLOR.text}> Download</Text>
        <Text dimColor>{`  ${ICON.dot}  `}</Text>
        <Text color={COLOR.accent} bold>
          y
        </Text>
        <Text color={COLOR.text}> Copy</Text>
        <Text dimColor>{`  ${ICON.dot}  `}</Text>
        <Text color={COLOR.accent} bold>
          e
        </Text>
        <Text color={COLOR.text}> Export</Text>
        <Text dimColor>{`  ${ICON.dot}  `}</Text>
        <Text color={COLOR.alt}>esc</Text>
        <Text dimColor> back</Text>
      </Box>
    </Box>
  );
}
