import React, { useEffect, useRef, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { saveProjectLlamaConfig } from '../../config.js';
import { findLlamaServer } from '../../providers/local-models.js';
import {
  getInstallationPlans, installLlamaServer, llamaInstallDirectory,
  type InstallationPlan,
} from '../../providers/llama-setup.js';
import { ChoicePrompt } from './ChoicePrompt.js';

export function LlamaSetupPrompt({ cwd, reason, onComplete }: {
  cwd: string;
  reason: string;
  onComplete: (ready: boolean) => void;
}) {
  const [step, setStep] = useState<'menu' | 'path' | 'loading' | 'plans' | 'installing'>('menu');
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [plans, setPlans] = useState<InstallationPlan[]>([]);
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; controller.current?.abort(); };
  }, []);

  const save = async (executable: string) => {
    await saveProjectLlamaConfig(cwd, { serverPath: executable }, false);
    if (mounted.current) onComplete(true);
  };
  const cancel = () => {
    if (controller.current) {
      controller.current.abort();
      setStatus('Canceling setup...');
    } else onComplete(false);
  };
  const run = async (operation: (signal: AbortSignal) => Promise<void>) => {
    if (controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setError('');
    try {
      await operation(abort.signal);
    } catch (failure) {
      if (!mounted.current) return;
      setError(abort.signal.aborted ? 'Setup canceled; no server was configured.'
        : failure instanceof Error ? failure.message : String(failure));
      setStep('menu');
    } finally {
      if (controller.current === abort) controller.current = null;
    }
  };

  useInput((input, key) => {
    if (step === 'menu' || step === 'plans') return;
    if (key.escape) { cancel(); return; }
    if (step !== 'path') return;
    if (key.return) {
      if (!path.trim()) { setError('Enter the llama-server executable path.'); return; }
      setStep('loading');
      setStatus('Checking executable path...');
      void run(async (signal) => {
        const executable = await findLlamaServer(path.trim().replace(/^"|"$/g, ''), process.env, cwd);
        signal.throwIfAborted();
        await save(executable);
      });
    } else if (key.backspace || key.delete) setPath((value) => value.slice(0, -1));
    else if (!key.ctrl && !key.meta && input) setPath((value) => value + input);
  });

  if (step === 'menu') return (
    <ChoicePrompt
      title="llama.cpp setup"
      detail={`${reason}\n${error ? `${error}\n` : ''}Do you want to continue without configuring a local llama-server?`}
      choices={[
        { value: 'skip', label: 'Yes - continue without setup (no local model will be loaded)' },
        { value: 'install', label: `No - install an official release in ${llamaInstallDirectory(cwd)}` },
        { value: 'path', label: 'Configure an existing llama-server executable' },
      ]}
      onCancel={cancel}
      onChoose={(choice) => {
        if (choice === 'skip') onComplete(false);
        else if (choice === 'path') { setStep('path'); setError(''); }
        else {
          setStep('loading'); setStatus('Checking official releases and GPU driver...');
          void run(async (signal) => {
            const available = await getInstallationPlans(signal);
            signal.throwIfAborted();
            if (mounted.current) { setPlans(available); setStep('plans'); }
          });
        }
      }}
    />
  );
  if (step === 'plans') return (
    <ChoicePrompt
      title="Confirm llama.cpp installation"
      detail={`${plans[0]?.recommendation}\n${plans[0]?.prerelease
        ? 'No compatible stable binaries are available. These official builds are marked PRERELEASE, not stable.'
        : 'Latest compatible stable release.'}\nEnter authorizes downloading, extracting, and running llama-server --version. No model is downloaded.`}
      choices={plans.map((plan, index) => ({
        value: String(index),
        label: `${plan.tag} - ${plan.backend}${index === 0 ? ' (recommended)' : ''} - ${Math.ceil(plan.assets.reduce((n, a) => n + a.size, 0) / 1024 ** 2)} MiB`,
      }))}
      onCancel={() => setStep('menu')}
      onChoose={(choice) => {
        const plan = plans[Number(choice)];
        if (!plan) return;
        setStep('installing'); setStatus('Preparing installation...');
        void run(async (signal) => {
          const executable = await installLlamaServer(cwd, plan, signal, (message) => {
            if (mounted.current) setStatus(message);
          });
          signal.throwIfAborted();
          await save(executable);
        });
      }}
    />
  );
  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1}>
      <Text bold>llama.cpp setup</Text>
      {step === 'path' ? <>
        <Text>Path to an existing llama-server executable:</Text>
        <Text>{path || '(type or paste the path)'}</Text>
        {error ? <Text>{error}</Text> : null}
        <Text dimColor>Enter: save · Esc: cancel</Text>
      </> : <>
        <Text>{status}</Text>
        <Text dimColor>Esc: cancel</Text>
      </>}
    </Box>
  );
}
