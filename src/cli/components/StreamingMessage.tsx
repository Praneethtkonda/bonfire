import React from 'react';
import { Box, Text } from 'ink';
import wrapAnsi from 'wrap-ansi';
import { AssistantMessage } from './Transcript.js';
import { glyphs, theme } from '../theme.js';
import { markdownLineCount } from '../markdown.js';

const RESERVED_NON_STREAMING_ROWS = 9;

export function streamingPreview(text: string, columns: number, rows: number) {
  const width = Math.max(1, columns - 2);
  // Keep the remaining rows for the spinner, input, footer, and their borders.
  const limit = Math.max(1, rows - RESERVED_NON_STREAMING_ROWS);
  const lines = wrapAnsi(text.replace(/\r\n?/g, '\n'), width, {
    hard: true, trim: false,
  }).split('\n');
  return {
    text: lines.slice(-limit).join('\n'),
    truncated: markdownLineCount(text, width) > limit,
    limit,
  };
}

export function StreamingMessage({ text, columns, rows }: {
  text: string; columns: number; rows: number;
}) {
  const preview = streamingPreview(text, columns, rows);
  if (!preview.truncated) return (
    <Box flexDirection="column" flexShrink={0}>
      <AssistantMessage text={text} />
    </Box>
  );
  return (
    <Box flexDirection="column" marginTop={1} flexShrink={0}>
      <Text color={theme.muted} wrap="truncate-end">
        Live tail (plain text) · full formatted reply appears when finished
      </Text>
      <Box>
        <Box width={2} flexShrink={0}><Text color={theme.body}>{glyphs.bullet}</Text></Box>
        <Text color={theme.body} wrap="truncate">{preview.text}</Text>
      </Box>
    </Box>
  );
}
