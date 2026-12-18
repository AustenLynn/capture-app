// Root error boundary: a crash while rendering shows a recoverable screen (in
// Spanish) instead of a white screen, and is recorded in the local error log.
import React from 'react';
import { Text, Pressable, StyleSheet, ScrollView } from 'react-native';
import * as Updates from 'expo-updates';
import { reportError } from '../diagnostics/report';
import { color, radius, space, type } from './theme';

interface State { error: Error | null; }

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: { componentStack?: string | null }) {
    void reportError('render', error, { fatal: true, contexto: info?.componentStack ?? undefined });
  }

  // Re-mount the app in place. State kept in SQLite (outbox, session) is untouched.
  private retry = () => this.setState({ error: null });

  // Full JS reload (also picks up a downloaded OTA fix). Not available in dev/Expo Go
  // → fall back to an in-place retry.
  private restart = async () => {
    try { await Updates.reloadAsync(); } catch { this.retry(); }
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <ScrollView style={s.screen} contentContainerStyle={s.wrap}>
        <Text style={s.title}>Algo salió mal</Text>
        <Text style={s.body}>
          La aplicación tuvo un problema inesperado. Las faenas que ya guardaste en este
          dispositivo no se pierden.
        </Text>
        <Pressable style={s.btn} onPress={this.retry} accessibilityRole="button">
          <Text style={s.btnText}>Reintentar</Text>
        </Pressable>
        <Pressable style={[s.btn, s.btnAlt]} onPress={this.restart} accessibilityRole="button">
          <Text style={[s.btnText, s.btnAltText]}>Reiniciar la aplicación</Text>
        </Pressable>
        <Text style={s.hint}>
          Si el problema continúa, avisa a tu coordinador y muéstrale este mensaje:
        </Text>
        <Text style={s.detail} selectable>{error.message || 'Error desconocido'}</Text>
      </ScrollView>
    );
  }
}

// System fonts on purpose: this screen must render even if the custom fonts failed.
const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.shell },
  wrap: { flexGrow: 1, justifyContent: 'center', padding: space.xxl },
  title: { fontSize: 26, fontWeight: '600', color: color.tide, textAlign: 'center', marginBottom: space.md },
  body: { fontSize: type.input, color: color.ink, textAlign: 'center', marginBottom: space.xl },
  btn: { backgroundColor: color.tide, borderRadius: radius.button, padding: space.lg, alignItems: 'center', marginBottom: space.md },
  btnAlt: { backgroundColor: 'transparent', borderWidth: 1, borderColor: color.tide },
  btnText: { color: color.white, fontWeight: '600', fontSize: type.input },
  btnAltText: { color: color.tide },
  hint: { color: color.stone, fontSize: type.caption, textAlign: 'center', marginTop: space.lg },
  detail: { color: color.stone, fontSize: type.caption, textAlign: 'center', marginTop: space.sm },
});
