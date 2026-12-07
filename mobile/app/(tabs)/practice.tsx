import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { AppScreen, Card, SectionTitle } from '@/components/AppScreen';
import { PrimaryButton } from '@/components/PrimaryButton';
import { useAuth } from '@/lib/AuthContext';
import { api } from '@/lib/api';
import { formatLocalDate, formatLocalTime } from '@/lib/datetime';
import { useAppTheme } from '@/lib/ThemeContext';

type Practice = {
  id: number;
  subtitle: string;
  description: string;
  created_at: string;
  liked?: number;
  comment_count?: number;
};

type PracticeComment = {
  id: number;
  practice_id: number;
  body_text: string;
  created_at: string;
};

export default function PracticeScreen() {
  const { data, refresh } = useAuth();
  const { colors } = useAppTheme();
  const [refreshing, setRefreshing] = useState(false);
  const [subtitle, setSubtitle] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [commentBusy, setCommentBusy] = useState(false);

  const practices = (data?.user_practices ?? []) as Practice[];
  const comments = (data?.practice_comments ?? []) as PracticeComment[];
  const opened = practices.find((p) => p.id === openId) ?? null;
  const openedComments = useMemo(
    () => comments.filter((c) => Number(c.practice_id) === Number(openId)),
    [comments, openId]
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  }, [refresh]);

  const save = async () => {
    const text = description.trim();
    if (!text) return;
    setBusy(true);
    try {
      await api.post('/api/practices', { subtitle: subtitle.trim(), description: text });
      setSubtitle('');
      setDescription('');
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: number) => {
    await api.post(`/api/practices/${id}/delete`);
    if (openId === id) setOpenId(null);
    await refresh();
  };

  const addComment = async () => {
    const text = commentDraft.trim();
    if (!text || openId == null) return;
    setCommentBusy(true);
    try {
      await api.post(`/api/practices/${openId}/comments`, { text });
      setCommentDraft('');
      await refresh();
    } finally {
      setCommentBusy(false);
    }
  };

  const removeComment = async (id: number) => {
    await api.post(`/api/practices/comments/${id}/delete`);
    await refresh();
  };

  return (
    <AppScreen title="Практика" refreshing={refreshing} onRefresh={onRefresh}>
      {opened ? (
        <>
          <Pressable onPress={() => setOpenId(null)} style={{ marginBottom: 12 }}>
            <Text style={{ color: colors.accent, fontWeight: '600' }}>← К практикам</Text>
          </Pressable>
          <SectionTitle>{opened.subtitle || 'Практика'}</SectionTitle>
          <Card>
            <Text style={{ color: colors.text, lineHeight: 22 }}>{opened.description}</Text>
            <View style={styles.row}>
              <Text style={{ color: colors.muted, fontSize: 12 }}>{formatLocalDate(opened.created_at)}</Text>
              <Pressable onPress={() => remove(opened.id)}>
                <Text style={{ color: '#c44' }}>Удалить</Text>
              </Pressable>
            </View>
          </Card>
          <SectionTitle>Комментарии</SectionTitle>
          {openedComments.length === 0 ? (
            <Text style={{ color: colors.muted, marginBottom: 10 }}>Пока нет комментариев</Text>
          ) : (
            openedComments.map((c) => (
              <Card key={c.id}>
                <Text style={{ color: colors.text, lineHeight: 20 }}>{c.body_text}</Text>
                <View style={styles.row}>
                  <Text style={{ color: colors.muted, fontSize: 12 }}>
                    {formatLocalDate(c.created_at)}
                    {formatLocalTime(c.created_at) ? ` · ${formatLocalTime(c.created_at)}` : ''}
                  </Text>
                  <Pressable onPress={() => removeComment(c.id)}>
                    <Text style={{ color: '#c44' }}>Удалить</Text>
                  </Pressable>
                </View>
              </Card>
            ))
          )}
          <Card>
            <TextInput
              multiline
              placeholder="Написать комментарий"
              placeholderTextColor={colors.muted}
              value={commentDraft}
              onChangeText={setCommentDraft}
              style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.inputBg }]}
            />
            <PrimaryButton
              title={commentBusy ? 'Сохранение…' : 'Добавить комментарий'}
              onPress={addComment}
              disabled={commentBusy || !commentDraft.trim()}
            />
          </Card>
        </>
      ) : (
        <>
          <SectionTitle>Мои практики</SectionTitle>
          <Card>
            <TextInput
              multiline
              placeholder="Описание практики"
              placeholderTextColor={colors.muted}
              value={description}
              onChangeText={setDescription}
              style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.inputBg }]}
            />
            <TextInput
              placeholder="Название (необязательно)"
              placeholderTextColor={colors.muted}
              value={subtitle}
              onChangeText={setSubtitle}
              style={[styles.single, { color: colors.text, borderColor: colors.border, backgroundColor: colors.inputBg }]}
            />
            <PrimaryButton title={busy ? 'Сохранение…' : 'Сохранить'} onPress={save} disabled={busy || !description.trim()} />
          </Card>

          {practices.map((p) => {
            const count = comments.filter((c) => Number(c.practice_id) === Number(p.id)).length || Number(p.comment_count) || 0;
            return (
              <Pressable key={p.id} onPress={() => setOpenId(p.id)}>
                <Card>
                  {p.subtitle ? (
                    <Text style={{ color: colors.text, fontWeight: '700', marginBottom: 6 }}>{p.subtitle}</Text>
                  ) : null}
                  <Text style={{ color: colors.text, lineHeight: 22 }} numberOfLines={3}>
                    {p.description}
                  </Text>
                  <View style={styles.row}>
                    <Text style={{ color: colors.muted, fontSize: 12 }}>{formatLocalDate(p.created_at)}</Text>
                    <Text style={{ color: colors.muted, fontSize: 12 }}>
                      💬{count > 0 ? ` ${count}` : ''}
                    </Text>
                    <Pressable onPress={() => remove(p.id)}>
                      <Text style={{ color: '#c44' }}>Удалить</Text>
                    </Pressable>
                  </View>
                </Card>
              </Pressable>
            );
          })}
        </>
      )}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  input: {
    minHeight: 100,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    textAlignVertical: 'top',
    marginBottom: 10,
  },
  single: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    marginBottom: 10,
  },
  row: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10, alignItems: 'center', gap: 8 },
});
