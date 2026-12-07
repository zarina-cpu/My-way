import React, { useCallback, useMemo, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { AppScreen, Card, SectionTitle } from '@/components/AppScreen';
import { PrimaryButton } from '@/components/PrimaryButton';
import { useAuth } from '@/lib/AuthContext';
import { api } from '@/lib/api';
import { formatLocalDate, formatLocalTime } from '@/lib/datetime';
import { useAppTheme } from '@/lib/ThemeContext';

type Insight = {
  id: number;
  source_type: string;
  title: string;
  body_text: string;
  section_label?: string;
  created_at: string;
  liked?: number;
  comment_count?: number;
};

type InsightComment = {
  id: number;
  insight_id: number;
  body_text: string;
  created_at: string;
};

function askDelete(message: string, onYes: () => void) {
  Alert.alert('Удалить?', message, [
    { text: 'Отмена', style: 'cancel' },
    { text: 'Удалить', style: 'destructive', onPress: onYes },
  ]);
}

export default function InsightsScreen() {
  const { data, refresh } = useAuth();
  const { colors } = useAppTheme();
  const [refreshing, setRefreshing] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [commentBusy, setCommentBusy] = useState(false);
  const [editComment, setEditComment] = useState<{ id: number; text: string } | null>(null);
  const [editBusy, setEditBusy] = useState(false);

  const insights = (data?.practice_insights ?? []) as Insight[];
  const comments = (data?.insight_comments ?? []) as InsightComment[];
  const opened = insights.find((item) => item.id === openId) ?? null;
  const openedComments = useMemo(
    () => comments.filter((c) => Number(c.insight_id) === Number(openId)),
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

  const remove = (id: number) => {
    askDelete('Удалить эту мысль безвозвратно?', async () => {
      await api.post(`/api/insights/${id}/delete`);
      if (openId === id) setOpenId(null);
      await refresh();
    });
  };

  const toggleLike = async (item: Insight) => {
    await api.post(`/api/insights/${item.id}/like`, { liked: !Boolean(Number(item.liked)) });
    await refresh();
  };

  const addComment = async () => {
    const text = commentDraft.trim();
    if (!text || openId == null) return;
    setCommentBusy(true);
    try {
      await api.post(`/api/insights/${openId}/comments`, { text });
      setCommentDraft('');
      await refresh();
    } finally {
      setCommentBusy(false);
    }
  };

  const saveCommentEdit = async () => {
    if (!editComment?.text.trim() || editBusy) return;
    setEditBusy(true);
    try {
      await api.put(`/api/insights/comments/${editComment.id}`, { text: editComment.text.trim() });
      setEditComment(null);
      await refresh();
    } finally {
      setEditBusy(false);
    }
  };

  const removeComment = (id: number) => {
    askDelete('Удалить этот комментарий?', async () => {
      await api.post(`/api/insights/comments/${id}/delete`);
      if (editComment?.id === id) setEditComment(null);
      await refresh();
    });
  };

  return (
    <AppScreen title="Мысли и идеи" refreshing={refreshing} onRefresh={onRefresh}>
      {opened ? (
        <>
          <Pressable onPress={() => setOpenId(null)} style={{ marginBottom: 12 }}>
            <Text style={{ color: colors.accent, fontWeight: '600' }}>← К мыслям</Text>
          </Pressable>
          <SectionTitle>{opened.section_label || opened.title || 'Мысль'}</SectionTitle>
          <Card>
            <Text style={{ color: colors.text, lineHeight: 22 }}>{opened.body_text}</Text>
            <View style={styles.row}>
              <Text style={{ color: colors.muted, fontSize: 12 }}>{formatLocalDate(opened.created_at)}</Text>
              <Pressable onPress={() => toggleLike(opened)}>
                <Text style={{ color: Boolean(Number(opened.liked)) ? colors.accent : colors.muted }}>
                  {Boolean(Number(opened.liked)) ? '♥' : '♡'}
                </Text>
              </Pressable>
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
                {editComment?.id === c.id ? (
                  <>
                    <TextInput
                      multiline
                      value={editComment.text}
                      onChangeText={(text) => setEditComment({ id: c.id, text })}
                      placeholderTextColor={colors.muted}
                      style={[
                        styles.input,
                        { color: colors.text, borderColor: colors.border, backgroundColor: colors.inputBg },
                      ]}
                    />
                    <View style={styles.row}>
                      <Pressable onPress={saveCommentEdit} disabled={editBusy}>
                        <Text style={{ color: colors.accent, fontWeight: '600' }}>
                          {editBusy ? 'Сохранение…' : 'Сохранить'}
                        </Text>
                      </Pressable>
                      <Pressable onPress={() => setEditComment(null)}>
                        <Text style={{ color: colors.muted }}>Отмена</Text>
                      </Pressable>
                    </View>
                  </>
                ) : (
                  <>
                    <Text style={{ color: colors.text, lineHeight: 20 }}>{c.body_text}</Text>
                    <View style={styles.row}>
                      <Text style={{ color: colors.muted, fontSize: 12 }}>
                        {formatLocalDate(c.created_at)}
                        {formatLocalTime(c.created_at) ? ` · ${formatLocalTime(c.created_at)}` : ''}
                      </Text>
                      <Pressable
                        onPress={() => setEditComment({ id: c.id, text: c.body_text })}
                      >
                        <Text style={{ color: colors.accent }}>Изменить</Text>
                      </Pressable>
                      <Pressable onPress={() => removeComment(c.id)}>
                        <Text style={{ color: '#c44' }}>Удалить</Text>
                      </Pressable>
                    </View>
                  </>
                )}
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
          <SectionTitle>Избранное</SectionTitle>
          {insights.length === 0 ? (
            <Text style={{ color: colors.muted }}>
              Отметьте записи сердечком. Удаление здесь не трогает «Твой день».
            </Text>
          ) : (
            insights.map((item) => {
              const count =
                comments.filter((c) => Number(c.insight_id) === Number(item.id)).length ||
                Number(item.comment_count) ||
                0;
              return (
                <Pressable key={item.id} onPress={() => setOpenId(item.id)}>
                  <Card>
                    <Text style={{ color: colors.text, fontWeight: '600', marginBottom: 6 }}>
                      {item.section_label || item.title}
                    </Text>
                    <Text style={{ color: colors.text, lineHeight: 22 }} numberOfLines={3}>
                      {item.body_text}
                    </Text>
                    <View style={styles.row}>
                      <Text style={{ color: colors.muted, fontSize: 12 }}>{formatLocalDate(item.created_at)}</Text>
                      <Text style={{ color: colors.muted, fontSize: 12 }}>
                        💬{count > 0 ? ` ${count}` : ''}
                      </Text>
                      <Pressable onPress={() => toggleLike(item)}>
                        <Text style={{ color: Boolean(Number(item.liked)) ? colors.accent : colors.muted }}>
                          {Boolean(Number(item.liked)) ? '♥' : '♡'}
                        </Text>
                      </Pressable>
                      <Pressable onPress={() => remove(item.id)}>
                        <Text style={{ color: '#c44' }}>Удалить</Text>
                      </Pressable>
                    </View>
                  </Card>
                </Pressable>
              );
            })
          )}
        </>
      )}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  input: {
    minHeight: 80,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    textAlignVertical: 'top',
    marginBottom: 10,
  },
  row: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10, alignItems: 'center', gap: 8 },
});
