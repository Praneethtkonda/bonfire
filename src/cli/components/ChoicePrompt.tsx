import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';

export interface PromptChoice {
  label: string;
  value: string;
}

export function ChoicePrompt({ title, detail, choices, onChoose, onCancel }: {
  title: string;
  detail?: string;
  choices: PromptChoice[];
  onChoose: (value: string) => void;
  onCancel: () => void;
}) {
  const [selected, setSelected] = useState(0);
  const index = Math.min(selected, Math.max(0, choices.length - 1));
  useInput((_input, key) => {
    if (key.escape) onCancel();
    else if (key.upArrow) setSelected((i) => (i - 1 + choices.length) % choices.length);
    else if (key.downArrow) setSelected((i) => (i + 1) % choices.length);
    else if (key.return && choices[index]) onChoose(choices[index].value);
  });
  const start = Math.max(0, index - 7);
  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1}>
      <Text bold>{title}</Text>
      {detail ? <Text>{detail}</Text> : null}
      {choices.slice(start, start + 8).map((choice, offset) => (
        <Text key={choice.value} bold={start + offset === index}>
          {start + offset === index ? '> ' : '  '}{choice.label}
        </Text>
      ))}
      <Text dimColor>Up/Down: choose · Enter: confirm · Esc: cancel ({index + 1}/{choices.length})</Text>
    </Box>
  );
}
