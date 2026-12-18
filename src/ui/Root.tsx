// What index.ts registers: config gate → error boundary → the app.
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import App from '../../App';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '../config';
import { validateConfig, type ConfigProblem } from '../configCheck';
import { ErrorBoundary } from './ErrorBoundary';
import { color, space, type } from './theme';

// EXPO_PUBLIC_* are inlined at build time, so this is fixed for the life of the bundle.
const problems = validateConfig(SUPABASE_URL, SUPABASE_ANON_KEY);

// Shown instead of the app when the build has no usable Supabase config. Variable
// NAMES only — never print the values.
function ConfigError({ problems }: { problems: ConfigProblem[] }) {
  return (
    <View style={s.wrap}>
      <Text style={s.title}>Configuración incompleta</Text>
      <Text style={s.body}>
        Esta versión de la aplicación se generó sin la configuración del servidor y no
        puede funcionar. No es un problema de tu cuenta ni de tu conexión.
      </Text>
      <Text style={s.body}>Avisa a tu coordinador para que instale una versión corregida.</Text>
      {problems.map((p) => (
        <Text key={p.variable} style={s.detail}>{p.variable}: {p.mensaje}</Text>
      ))}
    </View>
  );
}

export default function Root() {
  if (problems.length > 0) return <ConfigError problems={problems} />;
  return (
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  );
}

const s = StyleSheet.create({
  wrap: { flex: 1, justifyContent: 'center', padding: space.xxl, backgroundColor: color.shell },
  title: { fontSize: 26, fontWeight: '600', color: color.danger, textAlign: 'center', marginBottom: space.md },
  body: { fontSize: type.input, color: color.ink, textAlign: 'center', marginBottom: space.md },
  detail: { color: color.stone, fontSize: type.caption, textAlign: 'center', marginTop: space.sm },
});
